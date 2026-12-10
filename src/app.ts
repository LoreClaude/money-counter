// Бэкенд — программа на сервере, которая хранит данные и отвечает браузеру.
// Fastify — небольшой и быстрый веб-фреймворк для Node.js: описываем адреса
// (маршруты) и что на них отвечать.

import { fileURLToPath } from 'node:url';
import fastifyCookie from '@fastify/cookie';
import fastifyRateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { registerAdmin } from './admin.ts';
import type { MoneyDb } from './db.ts';
import { LiveHub } from './live.ts';
import { Moderator } from './moderation.ts';
import { Announcer, OverlayToken, registerOverlay } from './overlay.ts';
import { getPublicState } from './public-view.ts';
import { REPLAY_LIMITS, Replayer } from './replay.ts';

interface ReplayBody {
  from: string;
  to: string;
  kinds: ('donation' | 'topup' | 'expense')[];
  intervalMs: number;
  label?: string;
  dryRun?: boolean;
}

/** Любое время из браузера → ISO в UTC, как оно хранится в базе. null — не дата. */
function toIso(value: string): string | null {
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));

export interface AppOptions {
  logger?: boolean;
  adminPasswordHash?: string | null;
  trustProxy?: boolean;
  /** Токен оверлеев из OVERLAY_TOKEN; если не задан — генерируется и хранится в базе. */
  overlayToken?: string | null;
  /** Общие хаб и «глашатай» событий: их же использует приём донатов от провайдера. */
  hub?: LiveHub;
  announcer?: Announcer;
  /** Автомодерация имён и сообщений (по умолчанию — режим filter). */
  moderator?: Moderator;
  /** Состояние подключений к платёжным провайдерам — для админки. */
  providerStatus?: () => Record<string, unknown>;
  /** Ссылка для кнопки «Подогреть» на публичной странице (DONATE_URL). */
  donateUrl?: string | null;
}

// Заголовки безопасности для всех ответов. Главный — Content-Security-Policy:
// браузер выполнит только наши собственные скрипты, даже если кто-то умудрится
// подсунуть на страницу чужой код.
const SECURITY_HEADERS = {
  'content-security-policy':
    // connect-src: кроме своего сервера — только проверка, доступна ли зрителю оплата CloudTips.
    "default-src 'self'; connect-src 'self' https://api.cloudtips.ru; img-src 'self' data:; media-src 'self' https:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  // «Этот сайт открывай только по HTTPS» — браузер запомнит на год.
  // На http://localhost браузеры этот заголовок игнорируют, разработке он не мешает.
  'strict-transport-security': 'max-age=31536000',
} as const;

export async function buildApp(db: MoneyDb, opts: AppOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.logger ?? false,
    trustProxy: opts.trustProxy ?? false,
    bodyLimit: 16 * 1024,
  });

  app.addHook('onSend', async (_req, reply) => {
    reply.headers(SECURITY_HEADERS);
  });

  // Ограничение частоты запросов: не больше 300 в минуту с одного адреса.
  // Обычному зрителю хватит с запасом, а заваливать сервер запросами не выйдет.
  await app.register(fastifyRateLimit, { max: 300, timeWindow: '1 minute' });
  await app.register(fastifyCookie);

  // Страница, скрипты и стили отдаются как обычные файлы из папки public.
  await app.register(fastifyStatic, { root: PUBLIC_DIR });
  app.get('/admin', (_req, reply) => reply.sendFile('admin.html'));
  app.get('/overlay/counter', (_req, reply) => reply.sendFile('overlay/counter.html'));
  app.get('/overlay/alerts', (_req, reply) => reply.sendFile('overlay/alerts.html'));

  // Проверка «жив ли сервис» — её дёргает Docker каждые 30 секунд,
  // поэтому в лог она не пишется, чтобы не засорять его.
  app.get('/api/health', { logLevel: 'silent' }, async () => ({ ok: true }));

  // Сводка для счётчика: баланс, сколько пришло и сколько потрачено (в копейках).
  app.get('/api/summary', async () => db.getSummary());

  // Всё, что нужно публичной странице, одним запросом:
  // сводка, лента операций, таблица донатов и лидеры.
  const moderator = opts.moderator ?? new Moderator('filter');
  const donateUrl = opts.donateUrl ?? null;
  app.get('/api/state', async () => ({ ...getPublicState(db, moderator), donateUrl }));

  const hub = opts.hub ?? new LiveHub();
  const announcer = opts.announcer ?? new Announcer(db, hub, moderator);
  // Перед остановкой сервера закрываем «вечные» SSE-соединения, иначе он будет их ждать.
  app.addHook('preClose', async () => hub.close());

  const requireAdmin = registerAdmin(app, db, {
    passwordHash: opts.adminPasswordHash ?? null,
    moderator,
    onOperationAdded: (op) => announcer.operationAdded(op),
    onOperationsChanged: () => announcer.changed(),
  });

  app.get('/api/admin/providers', { onRequest: requireAdmin }, async () => opts.providerStatus?.() ?? {});

  registerOverlay(app, {
    db,
    hub,
    announcer,
    token: new OverlayToken(db, opts.overlayToken ?? null),
    requireAdmin,
  });

  // Повтор операций за период в оверлеях (для видео).
  const replayer = new Replayer(db, hub, announcer, moderator);
  app.addHook('preClose', async () => {
    replayer.stop();
  });

  app.post<{ Body: ReplayBody }>(
    '/api/admin/replay',
    {
      onRequest: requireAdmin,
      schema: {
        body: {
          type: 'object',
          required: ['from', 'to', 'kinds', 'intervalMs'],
          additionalProperties: false,
          properties: {
            from: { type: 'string', maxLength: 40 },
            to: { type: 'string', maxLength: 40 },
            kinds: {
              type: 'array',
              minItems: 1,
              uniqueItems: true,
              items: { enum: ['donation', 'topup', 'expense'] },
            },
            intervalMs: {
              type: 'integer',
              minimum: REPLAY_LIMITS.minIntervalMs,
              maximum: REPLAY_LIMITS.maxIntervalMs,
            },
            label: { type: 'string', maxLength: 40 },
            dryRun: { type: 'boolean' },
          },
        },
      },
    },
    async (req, reply) => {
      const from = toIso(req.body.from);
      const to = toIso(req.body.to);
      if (!from || !to) return reply.code(400).send({ error: 'Неверная дата начала или конца периода' });
      if (from >= to) return reply.code(400).send({ error: 'Начало периода должно быть раньше конца' });
      const request = { ...req.body, from, to };
      const plan = req.body.dryRun ? replayer.plan(request) : replayer.start(request);
      return { ...plan, started: !req.body.dryRun && plan.count > 0, overlays: hub.count('overlay') };
    },
  );

  app.post('/api/admin/replay/stop', { onRequest: requireAdmin }, async () => ({ stopped: replayer.stop() }));

  return app;
}
