// Оверлеи для OBS и «живые» обновления.
//
// Оверлей — это обычная веб-страница с прозрачным фоном, которую OBS
// накладывает поверх видео (источник «Браузер»). Чтобы никто посторонний
// не мог подключиться к потоку событий, в адресе оверлея есть секретный токен.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { AdminGuard } from './admin.ts';
import { categoryLabel } from './categories.ts';
import type { MoneyDb, Operation } from './db.ts';
import type { LiveHub } from './live.ts';
import type { Moderator } from './moderation.ts';

const TOKEN_KEY = 'overlay_token';

/** Что получает оверлей о новой операции. Только то, что можно показать на стриме. */
export function toOverlayEvent(op: Operation, moderator: Moderator) {
  return {
    type: op.kind,
    id: op.id,
    amount: op.amount,
    name: op.kind === 'donation' ? (moderator.show(op.donorName) ?? 'Аноним') : null,
    message: op.hidden ? null : moderator.show(op.message),
    category: op.category,
    categoryLabel: categoryLabel(op.category),
  };
}

/** Рассылает новости: публичной странице — «данные изменились», оверлеям — подробности. */
export class Announcer {
  readonly #db: MoneyDb;
  readonly #hub: LiveHub;
  readonly #moderator: Moderator;

  constructor(db: MoneyDb, hub: LiveHub, moderator: Moderator) {
    this.#db = db;
    this.#hub = hub;
    this.#moderator = moderator;
  }

  summaryEvent() {
    return { type: 'summary', summary: this.#db.getSummary() };
  }

  // Пока идёт проигрывание операций за период (повтор для видео), настоящие
  // события оверлеям не отправляются, а копятся и уходят сразу после повтора.
  #held: object[] | null = null;

  operationAdded(op: Operation): void {
    // Скрытое до проверки сообщение не показываем алертом вовсе — только меняем баланс.
    if (!(op.hidden && op.message)) this.#toOverlay(toOverlayEvent(op, this.#moderator));
    this.changed();
  }

  changed(): void {
    this.#hub.publish('public', { type: 'changed' });
    if (this.#held) return; // актуальную сводку оверлеи получат после повтора
    this.#hub.publish('overlay', this.summaryEvent());
  }

  /** Начало повтора: придержать настоящие события для оверлеев. */
  hold(): void {
    this.#held ??= [];
  }

  /** Конец повтора: вернуть оверлеям реальный баланс и отдать придержанные события. */
  release(): void {
    const held = this.#held ?? [];
    this.#held = null;
    this.#hub.publish('overlay', this.summaryEvent());
    for (const event of held) this.#hub.publish('overlay', event);
  }

  #toOverlay(event: object): void {
    if (this.#held) this.#held.push(event);
    else this.#hub.publish('overlay', event);
  }
}

const sha256 = (v: string) => createHash('sha256').update(v).digest();

export class OverlayToken {
  readonly #db: MoneyDb;
  readonly #fromEnv: string | null;

  constructor(db: MoneyDb, fromEnv: string | null) {
    this.#db = db;
    this.#fromEnv = fromEnv;
    if (!fromEnv && !db.getSetting(TOKEN_KEY)) this.rotate();
  }

  /** Токен из OVERLAY_TOKEN, иначе — сгенерированный и сохранённый в базе. */
  get value(): string {
    return this.#fromEnv ?? this.#db.getSetting(TOKEN_KEY)!;
  }

  get isFromEnv(): boolean {
    return this.#fromEnv !== null;
  }

  rotate(): string {
    const token = randomBytes(24).toString('base64url');
    this.#db.setSetting(TOKEN_KEY, token);
    return token;
  }

  /** Сравнение за одинаковое время: по скорости ответа токен не подобрать. */
  matches(candidate: unknown): boolean {
    return typeof candidate === 'string' && timingSafeEqual(sha256(candidate), sha256(this.value));
  }
}

export interface OverlayOptions {
  db: MoneyDb;
  hub: LiveHub;
  announcer: Announcer;
  token: OverlayToken;
  requireAdmin: AdminGuard;
}

export function registerOverlay(app: FastifyInstance, opts: OverlayOptions): void {
  const { hub, announcer, token, requireAdmin } = opts;

  // Публичный поток: страница узнаёт, что данные изменились, и перезапрашивает их.
  app.get('/api/live', (req, reply) => hub.open(req, reply, 'public'));

  // Поток для оверлеев — только с правильным токеном.
  app.get<{ Querystring: { token?: string } }>('/api/overlay/live', (req, reply) => {
    if (!token.matches(req.query.token)) {
      reply.code(401).send({ error: 'Неверный токен оверлея' });
      return;
    }
    hub.open(req, reply, 'overlay', [announcer.summaryEvent()]);
  });

  // ── Управление из админки ──────────────────────────────

  app.get('/api/admin/overlay', { onRequest: requireAdmin }, async () => ({
    token: token.value,
    fromEnv: token.isFromEnv,
    connected: hub.count('overlay'),
  }));

  app.post('/api/admin/overlay/rotate', { onRequest: requireAdmin }, async (_req, reply) => {
    if (token.isFromEnv) {
      return reply.code(409).send({ error: 'Токен задан в OVERLAY_TOKEN — поменяйте его в .env на сервере' });
    }
    const value = token.rotate();
    hub.disconnect('overlay'); // старые ссылки перестают работать сразу
    return { token: value };
  });

  // Тестовый алерт: ничего не пишет в базу, только показывает алерт в OBS.
  app.post<{ Body: { kind: 'donation' | 'expense' } }>(
    '/api/admin/overlay/test',
    {
      onRequest: requireAdmin,
      schema: {
        body: {
          type: 'object',
          required: ['kind'],
          additionalProperties: false,
          properties: { kind: { enum: ['donation', 'expense'] } },
        },
      },
    },
    async (req) => {
      const sample =
        req.body.kind === 'donation'
          ? {
              type: 'donation',
              name: 'Тестовый донатер',
              amount: 50_000,
              message: 'Это проверка алерта. Всё работает!',
              category: null,
              categoryLabel: null,
            }
          : {
              type: 'expense',
              name: null,
              amount: 35_000,
              message: 'Шаурма (тест)',
              category: 'food',
              categoryLabel: categoryLabel('food'),
            };
      hub.publish('overlay', { id: 0, ...sample, test: true });
      return { ok: true, delivered: hub.count('overlay') };
    },
  );
}
