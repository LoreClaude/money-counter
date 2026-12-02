import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';
import { MoneyDb } from '../src/db.ts';
import { hashPassword } from '../src/password.ts';

const PASSWORD = 'test-password-for-tests-only';
const HASH = hashPassword(PASSWORD);

async function setup() {
  const db = new MoneyDb(':memory:');
  const app = await buildApp(db, { adminPasswordHash: HASH });
  return { db, app };
}

async function login(app: FastifyInstance): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/admin/login', payload: { password: PASSWORD } });
  assert.equal(res.statusCode, 200);
  const cookie = res.cookies.find((c) => c.name === 'mc_session');
  assert.ok(cookie, 'сервер должен выдать cookie сессии');
  assert.equal(cookie.httpOnly, true);
  assert.equal(cookie.secure, true);
  assert.equal(cookie.sameSite, 'Strict');
  return `mc_session=${cookie.value}`;
}

test('без входа админка закрыта', async () => {
  const { db, app } = await setup();
  for (const [method, url] of [
    ['GET', '/api/admin/operations'],
    ['POST', '/api/admin/operations'],
    ['PATCH', '/api/admin/operations/1'],
    ['DELETE', '/api/admin/operations/1'],
  ] as const) {
    const res = await app.inject({ method, url, payload: method === 'GET' || method === 'DELETE' ? undefined : {} });
    assert.equal(res.statusCode, 401, `${method} ${url}`);
  }
  await app.close();
  db.close();
});

test('неверный пароль — 401, верный — вход', async () => {
  const { db, app } = await setup();
  const bad = await app.inject({ method: 'POST', url: '/api/admin/login', payload: { password: 'nope' } });
  assert.equal(bad.statusCode, 401);
  assert.equal(bad.cookies.length, 0);

  const cookie = await login(app);
  const me = await app.inject({ method: 'GET', url: '/api/admin/me', headers: { cookie } });
  assert.deepEqual(me.json(), { authenticated: true, configured: true });
  await app.close();
  db.close();
});

test('поддельный токен не пускает', async () => {
  const { db, app } = await setup();
  const res = await app.inject({ method: 'GET', url: '/api/admin/operations', headers: { cookie: 'mc_session=forged' } });
  assert.equal(res.statusCode, 401);
  await app.close();
  db.close();
});

test('выход завершает сессию на сервере', async () => {
  const { db, app } = await setup();
  const cookie = await login(app);
  await app.inject({ method: 'POST', url: '/api/admin/logout', headers: { cookie } });
  const res = await app.inject({ method: 'GET', url: '/api/admin/operations', headers: { cookie } });
  assert.equal(res.statusCode, 401);
  await app.close();
  db.close();
});

test('подбор пароля упирается в лимит попыток', async () => {
  const { db, app } = await setup();
  const codes: number[] = [];
  for (let i = 0; i < 6; i++) {
    const res = await app.inject({ method: 'POST', url: '/api/admin/login', payload: { password: `guess-${i}` } });
    codes.push(res.statusCode);
  }
  assert.deepEqual(codes, [401, 401, 401, 401, 401, 429]);
  await app.close();
  db.close();
});

test('если пароль не задан, войти нельзя', async () => {
  const db = new MoneyDb(':memory:');
  const app = await buildApp(db);
  const res = await app.inject({ method: 'POST', url: '/api/admin/login', payload: { password: 'anything' } });
  assert.equal(res.statusCode, 503);
  await app.close();
  db.close();
});

test('списание, ручной донат и свои деньги меняют баланс', async () => {
  const { db, app } = await setup();
  const cookie = await login(app);
  const post = (payload: object) =>
    app.inject({ method: 'POST', url: '/api/admin/operations', headers: { cookie }, payload });

  assert.equal((await post({ kind: 'topup', amount: '10 000', message: 'Стартовый капитал' })).statusCode, 201);
  assert.equal((await post({ kind: 'donation', amount: '500', name: 'vibe_coder', message: 'Удачи!' })).statusCode, 201);
  assert.equal((await post({ kind: 'expense', amount: '350,50', category: 'food', message: 'Шаурма' })).statusCode, 201);

  assert.deepEqual(db.getSummary(), {
    balance: 1_000_000 + 50_000 - 35_050,
    donated: 50_000,
    toppedUp: 1_000_000,
    spent: 35_050,
    donationCount: 1,
  });
  // Свои деньги в лидеры не попадают.
  assert.deepEqual(
    db.getLeaderboard().map((e) => e.name),
    ['vibe_coder'],
  );
  await app.close();
  db.close();
});

test('ошибки в форме отклоняются с понятным текстом', async () => {
  const { db, app } = await setup();
  const cookie = await login(app);
  const post = (payload: object) =>
    app.inject({ method: 'POST', url: '/api/admin/operations', headers: { cookie }, payload });

  const cases: [object, RegExp][] = [
    [{ kind: 'expense', amount: '0', category: 'food' }, /Сумма/],
    [{ kind: 'expense', amount: 'много', category: 'food' }, /Сумма/],
    [{ kind: 'expense', amount: '100', category: 'casino' }, /категори/],
    [{ kind: 'donation', amount: '100', name: '   ' }, /имя/],
    [{ kind: 'expense', amount: '100', category: 'food', message: 'x'.repeat(201) }, /200/],
  ];
  for (const [payload, expected] of cases) {
    const res = await post(payload);
    assert.equal(res.statusCode, 400, JSON.stringify(payload));
    assert.match(res.json().error, expected);
  }
  assert.equal((await post({ kind: 'steal', amount: '100' })).statusCode, 400);
  assert.equal(db.getSummary().balance, 0);
  await app.close();
  db.close();
});

test('скрыть сообщение и удалить операцию', async () => {
  const { db, app } = await setup();
  const cookie = await login(app);
  const op = db.addOperation({ kind: 'donation', amount: 100, donorName: 'spam', message: 'реклама' });
  assert.ok(op);

  const hide = await app.inject({
    method: 'PATCH',
    url: `/api/admin/operations/${op.id}`,
    headers: { cookie },
    payload: { hidden: true },
  });
  assert.equal(hide.statusCode, 200);
  assert.equal(hide.json().hidden, true);

  const del = await app.inject({ method: 'DELETE', url: `/api/admin/operations/${op.id}`, headers: { cookie } });
  assert.equal(del.statusCode, 200);
  assert.equal(db.getSummary().donated, 0);

  const again = await app.inject({ method: 'DELETE', url: `/api/admin/operations/${op.id}`, headers: { cookie } });
  assert.equal(again.statusCode, 404);
  await app.close();
  db.close();
});

test('запросы с чужого сайта отклоняются (CSRF)', async () => {
  const { db, app } = await setup();
  const cookie = await login(app);
  const res = await app.inject({
    method: 'POST',
    url: '/api/admin/operations',
    headers: { cookie, origin: 'https://evil.example', host: 'money.example' },
    payload: { kind: 'expense', amount: '100', category: 'food' },
  });
  assert.equal(res.statusCode, 403);
  assert.equal(db.getSummary().spent, 0);
  await app.close();
  db.close();
});

test('страница админки отдаётся с заголовками безопасности', async () => {
  const { db, app } = await setup();
  const res = await app.inject({ method: 'GET', url: '/admin' });
  assert.equal(res.statusCode, 200);
  assert.match(res.body, /id="loginForm"/);
  assert.match(String(res.headers['content-security-policy']), /default-src 'self'/);
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  await app.close();
  db.close();
});
