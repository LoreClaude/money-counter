// Админка: вход по паролю и управление операциями.
//
// Как устроен вход:
// 1. Вы отправляете пароль → сервер сверяет его с хешем из ADMIN_PASSWORD_HASH.
// 2. Сервер выдаёт случайный токен в cookie. Cookie недоступна скриптам на странице
//    (HttpOnly), ходит только по HTTPS (Secure) и только с нашего же сайта (SameSite=Strict).
// 3. Дальше каждый запрос админки проверяет этот токен.

import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { categoryLabel, EXPENSE_CATEGORIES, isExpenseCategory } from './categories.ts';
import type { MoneyDb, NewOperation, Operation } from './db.ts';
import { parseRubles } from './money.ts';
import type { Moderator } from './moderation.ts';
import { verifyPassword } from './password.ts';

const COOKIE = 'mc_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 дней

const LIMITS = { name: 64, message: 500, comment: 200 } as const;

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

function originHost(origin: string): string | null {
  try {
    return new URL(origin).host;
  } catch {
    return null; // например, Origin: null
  }
}

export interface AdminOptions {
  passwordHash: string | null;
  /** Чтобы показать в админке, какие сообщения автофильтр изменил. */
  moderator?: Moderator;
  /** Кому сообщить об изменениях (страница и оверлеи в реальном времени). */
  onOperationAdded?: (op: Operation) => void;
  onOperationsChanged?: () => void;
}

export type AdminGuard = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

/** Регистрирует маршруты админки и возвращает «охранника» для других закрытых маршрутов. */
export function registerAdmin(app: FastifyInstance, db: MoneyDb, opts: AdminOptions): AdminGuard {
  const sessionToken = (req: FastifyRequest): string | null => {
    const raw = req.cookies[COOKIE];
    return raw ? raw : null;
  };

  const isAuthenticated = (req: FastifyRequest): boolean => {
    const token = sessionToken(req);
    return token !== null && db.isSessionValid(sha256(token));
  };

  // Защита от подделки запросов с чужих сайтов (CSRF): изменять данные можно
  // только запросами, пришедшими со страницы нашего же сайта.
  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/api/admin/') || req.method === 'GET' || req.method === 'HEAD') return;
    const origin = req.headers.origin;
    if (origin !== undefined && originHost(origin) !== req.headers.host) {
      return reply.code(403).send({ error: 'Запрос с чужого сайта отклонён' });
    }
  });

  const requireAdmin: AdminGuard = async (req, reply) => {
    if (!isAuthenticated(req)) return reply.code(401).send({ error: 'Нужно войти' });
  };

  // ── Вход и выход ────────────────────────────────────────

  app.post<{ Body: { password: string } }>(
    '/api/admin/login',
    {
      // Не больше 5 попыток за 15 минут с одного адреса: подбирать пароль бессмысленно.
      config: { rateLimit: { max: 5, timeWindow: '15 minutes' } },
      schema: {
        body: {
          type: 'object',
          required: ['password'],
          properties: { password: { type: 'string', minLength: 1, maxLength: 200 } },
        },
      },
    },
    async (req, reply) => {
      if (!opts.passwordHash) {
        return reply.code(503).send({ error: 'Админка не настроена: задайте ADMIN_PASSWORD_HASH' });
      }
      if (!(await verifyPassword(req.body.password, opts.passwordHash))) {
        req.log.warn({ ip: req.ip }, 'неудачная попытка входа в админку');
        return reply.code(401).send({ error: 'Неверный пароль' });
      }
      const token = randomBytes(32).toString('base64url');
      db.createSession(sha256(token), Date.now() + SESSION_TTL_MS);
      reply.setCookie(COOKIE, token, {
        path: '/',
        httpOnly: true,
        secure: true,
        sameSite: 'strict',
        maxAge: SESSION_TTL_MS / 1000,
      });
      return { ok: true };
    },
  );

  app.post('/api/admin/logout', async (req, reply) => {
    const token = sessionToken(req);
    if (token) db.deleteSession(sha256(token));
    reply.clearCookie(COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/api/admin/me', async (req) => ({
    authenticated: isAuthenticated(req),
    configured: opts.passwordHash !== null,
  }));

  // ── Операции ────────────────────────────────────────────

  app.get('/api/admin/categories', { onRequest: requireAdmin }, async () => EXPENSE_CATEGORIES);

  app.get<{ Querystring: { limit?: number; offset?: number } }>(
    '/api/admin/operations',
    {
      onRequest: requireAdmin,
      schema: {
        querystring: {
          type: 'object',
          properties: {
            limit: { type: 'integer', minimum: 1, maximum: 500, default: 100 },
            offset: { type: 'integer', minimum: 0, default: 0 },
          },
        },
      },
    },
    async (req) => ({
      summary: db.getSummary(),
      operations: db
        .listOperations(req.query.limit, req.query.offset)
        .map((op) => ({
          ...op,
          categoryLabel: categoryLabel(op.category),
          // true, если зрители видят не оригинал, а очищенный текст
          filtered:
            opts.moderator !== undefined &&
            (opts.moderator.show(op.message) !== op.message || opts.moderator.show(op.donorName) !== op.donorName),
        })),
    }),
  );

  app.post<{ Body: OperationBody }>(
    '/api/admin/operations',
    {
      onRequest: requireAdmin,
      schema: {
        body: {
          type: 'object',
          required: ['kind', 'amount'],
          additionalProperties: false,
          properties: {
            kind: { enum: ['donation', 'topup', 'expense'] },
            amount: { type: ['string', 'number'] },
            name: { type: 'string', maxLength: LIMITS.name },
            message: { type: 'string', maxLength: LIMITS.message },
            category: { type: 'string' },
          },
        },
      },
    },
    async (req, reply) => {
      const result = validateOperation(req.body);
      if ('error' in result) return reply.code(400).send({ error: result.error });
      const op = db.addOperation(result);
      if (op) opts.onOperationAdded?.(op);
      return reply.code(201).send(op);
    },
  );

  app.patch<{ Params: { id: number }; Body: { hidden: boolean } }>(
    '/api/admin/operations/:id',
    {
      onRequest: requireAdmin,
      schema: {
        params: { type: 'object', properties: { id: { type: 'integer', minimum: 1 } } },
        body: {
          type: 'object',
          required: ['hidden'],
          additionalProperties: false,
          properties: { hidden: { type: 'boolean' } },
        },
      },
    },
    async (req, reply) => {
      if (!db.setHidden(req.params.id, req.body.hidden)) return reply.code(404).send({ error: 'Операция не найдена' });
      opts.onOperationsChanged?.();
      return db.getOperation(req.params.id);
    },
  );

  app.delete<{ Params: { id: number } }>(
    '/api/admin/operations/:id',
    {
      onRequest: requireAdmin,
      schema: { params: { type: 'object', properties: { id: { type: 'integer', minimum: 1 } } } },
    },
    async (req, reply) => {
      if (!db.deleteOperation(req.params.id)) return reply.code(404).send({ error: 'Операция не найдена' });
      opts.onOperationsChanged?.();
      return { ok: true };
    },
  );

  return requireAdmin;
}

interface OperationBody {
  kind: 'donation' | 'topup' | 'expense';
  amount: string | number;
  name?: string;
  message?: string;
  category?: string;
}

/** Проверяет форму и превращает её в операцию для базы. */
export function validateOperation(body: OperationBody): NewOperation | { error: string } {
  const amount = parseRubles(body.amount);
  if (amount === null) return { error: 'Сумма: число больше нуля, не больше двух знаков после запятой' };

  const name = body.name?.trim() ?? '';
  const message = body.message?.trim() ?? '';

  switch (body.kind) {
    case 'donation':
      if (!name) return { error: 'У доната должно быть имя' };
      return { kind: 'donation', amount, donorName: name, message: message || null, source: 'manual' };

    case 'topup':
      if (message.length > LIMITS.comment) return { error: `Комментарий — до ${LIMITS.comment} символов` };
      return { kind: 'topup', amount, message: message || null, source: 'manual' };

    case 'expense':
      if (!isExpenseCategory(body.category)) return { error: 'Выберите категорию из списка' };
      if (message.length > LIMITS.comment) return { error: `Комментарий — до ${LIMITS.comment} символов` };
      return { kind: 'expense', amount, category: body.category, message: message || null, source: 'manual' };
  }
}
