import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';
import { MoneyDb } from '../src/db.ts';
import { hashPassword } from '../src/password.ts';

const PASSWORD = 'test-password-for-tests-only';
const TOKEN = 'overlay-token-for-tests-1234567890';

async function setup() {
  const db = new MoneyDb(':memory:');
  const app = await buildApp(db, { adminPasswordHash: hashPassword(PASSWORD), overlayToken: TOKEN });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const { port } = app.server.address() as { port: number };
  const base = `http://127.0.0.1:${port}`;
  const login = await fetch(`${base}/api/admin/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: PASSWORD }),
  });
  const cookie = login.headers.getSetCookie()[0]!.split(';')[0]!;
  return { db, app, base, cookie };
}

/** Подключается к SSE и собирает события, пока не наберётся `count` штук. */
async function collectEvents(url: string, count: number, trigger: () => Promise<unknown>) {
  const controller = new AbortController();
  const res = await fetch(url, { signal: controller.signal });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/);
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();

  const events: Record<string, unknown>[] = [];
  let buffer = '';
  let triggered = false;
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    while (events.length < count) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      for (let i = buffer.indexOf('\n\n'); i !== -1; i = buffer.indexOf('\n\n')) {
        const chunk = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        const data = chunk.split('\n').find((l) => l.startsWith('data: '));
        if (data) events.push(JSON.parse(data.slice(6)));
      }
      if (!triggered) {
        triggered = true;
        await trigger();
      }
    }
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
  return events;
}

async function teardown(app: FastifyInstance, db: MoneyDb) {
  await app.close();
  db.close();
}

test('оверлей без токена или с чужим токеном не подключается', async () => {
  const { db, app, base } = await setup();
  assert.equal((await fetch(`${base}/api/overlay/live`)).status, 401);
  assert.equal((await fetch(`${base}/api/overlay/live?token=wrong`)).status, 401);
  await teardown(app, db);
});

test('донат из админки мгновенно приходит в оверлей', async () => {
  const { db, app, base, cookie } = await setup();
  const events = await collectEvents(`${base}/api/overlay/live?token=${TOKEN}`, 3, () =>
    fetch(`${base}/api/admin/operations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ kind: 'donation', amount: '500', name: 'vibe_coder', message: 'Удачи!' }),
    }),
  );
  // 1) сводка при подключении, 2) сам донат, 3) новая сводка
  assert.equal(events[0]!.type, 'summary');
  assert.deepEqual(events[1], {
    type: 'donation',
    id: 1,
    amount: 50_000,
    name: 'vibe_coder',
    message: 'Удачи!',
    category: null,
    categoryLabel: null,
  });
  assert.equal((events[2] as { summary: { balance: number } }).summary.balance, 50_000);
  await teardown(app, db);
});

test('публичная страница получает сигнал «данные изменились»', async () => {
  const { db, app, base, cookie } = await setup();
  const events = await collectEvents(`${base}/api/live`, 1, () =>
    fetch(`${base}/api/admin/operations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ kind: 'expense', amount: '350', category: 'food', message: 'Шаурма' }),
    }),
  );
  assert.deepEqual(events, [{ type: 'changed' }]);
  await teardown(app, db);
});

test('тестовый алерт доходит до оверлея и не пишется в базу', async () => {
  const { db, app, base, cookie } = await setup();
  const events = await collectEvents(`${base}/api/overlay/live?token=${TOKEN}`, 2, () =>
    fetch(`${base}/api/admin/overlay/test`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ kind: 'expense' }),
    }),
  );
  assert.equal(events[1]!.type, 'expense');
  assert.equal(events[1]!.test, true);
  assert.equal(db.getSummary().spent, 0);
  await teardown(app, db);
});

test('токен из базы: смена токена отключает старые ссылки', async () => {
  const db = new MoneyDb(':memory:');
  const app = await buildApp(db, { adminPasswordHash: hashPassword(PASSWORD) });
  const login = await app.inject({ method: 'POST', url: '/api/admin/login', payload: { password: PASSWORD } });
  const cookie = `mc_session=${login.cookies[0]!.value}`;

  const before = (await app.inject({ method: 'GET', url: '/api/admin/overlay', headers: { cookie } })).json();
  assert.ok(before.token.length >= 32, 'токен сгенерирован автоматически');
  assert.equal(before.fromEnv, false);

  const rotated = (await app.inject({ method: 'POST', url: '/api/admin/overlay/rotate', headers: { cookie } })).json();
  assert.notEqual(rotated.token, before.token);
  const old = await app.inject({ method: 'GET', url: `/api/overlay/live?token=${before.token}` });
  assert.equal(old.statusCode, 401);

  await app.close();
  db.close();
});

test('без входа управлять оверлеями нельзя', async () => {
  const db = new MoneyDb(':memory:');
  const app = await buildApp(db, { adminPasswordHash: hashPassword(PASSWORD) });
  for (const [method, url] of [
    ['GET', '/api/admin/overlay'],
    ['POST', '/api/admin/overlay/rotate'],
    ['POST', '/api/admin/overlay/test'],
  ] as const) {
    const res = await app.inject({ method, url, payload: method === 'POST' ? { kind: 'donation' } : undefined });
    assert.equal(res.statusCode, 401, `${method} ${url}`);
  }
  await app.close();
  db.close();
});

test('страницы оверлеев отдаются', async () => {
  const db = new MoneyDb(':memory:');
  const app = await buildApp(db);
  for (const url of ['/overlay/counter', '/overlay/alerts']) {
    const res = await app.inject({ method: 'GET', url });
    assert.equal(res.statusCode, 200, url);
  }
  await app.close();
  db.close();
});
