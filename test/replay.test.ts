import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildApp } from '../src/app.ts';
import { MoneyDb } from '../src/db.ts';
import { hashPassword } from '../src/password.ts';

const PASSWORD = 'test-password-for-tests-only';
const TOKEN = 'overlay-token-for-tests-1234567890';

function seed(db: MoneyDb) {
  db.addOperation({ kind: 'topup', amount: 100_000, createdAt: '2026-11-20T10:00:00.000Z' });
  db.addOperation({ kind: 'expense', amount: 5_000, category: 'food', message: 'старая трата', createdAt: '2026-11-25T10:00:00.000Z' });
  db.addOperation({ kind: 'expense', amount: 35_000, category: 'food', message: 'Шаурма', createdAt: '2026-12-01T10:00:00.000Z' });
  db.addOperation({ kind: 'donation', amount: 4_900, donorName: 'Lore', createdAt: '2026-12-02T10:00:00.000Z' });
  db.addOperation({ kind: 'expense', amount: 89_000, category: 'services', message: 'VPS', createdAt: '2026-12-03T10:00:00.000Z' });
}

test('баланс на начало периода и операции за период', () => {
  const db = new MoneyDb(':memory:');
  seed(db);
  assert.equal(db.balanceBefore('2026-12-01T00:00:00.000Z'), 95_000);
  const ops = db.listOperationsBetween('2026-12-01T00:00:00.000Z', '2026-12-04T00:00:00.000Z', ['expense']);
  assert.deepEqual(ops.map((o) => o.message), ['Шаурма', 'VPS'], 'только траты, по порядку');
  const all = db.listOperationsBetween('2026-12-01T00:00:00.000Z', '2026-12-04T00:00:00.000Z', ['expense', 'donation', 'topup']);
  assert.equal(all.length, 3);
  db.close();
});

async function setup() {
  const db = new MoneyDb(':memory:');
  seed(db);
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
  const post = (url: string, body?: object) =>
    fetch(`${base}${url}`, {
      method: 'POST',
      headers: body ? { 'content-type': 'application/json', cookie } : { cookie },
      body: body ? JSON.stringify(body) : undefined,
    });
  return { db, app, base, post };
}

const PERIOD = { from: '2026-12-01T00:00:00.000Z', to: '2026-12-04T00:00:00.000Z' };

test('предпросмотр: сколько операций и как изменится баланс', async () => {
  const { db, app, post } = await setup();
  const plan = await (await post('/api/admin/replay', { ...PERIOD, kinds: ['expense'], intervalMs: 3000, dryRun: true })).json();
  assert.equal(plan.count, 2);
  assert.equal(plan.startBalance, 95_000);
  assert.equal(plan.endBalance, 95_000 - 35_000 - 89_000);
  assert.equal(plan.started, false);
  await app.close();
  db.close();
});

test('повтор проигрывает траты в оверлее и возвращает реальный баланс', async () => {
  const { db, app, base, post } = await setup();
  const controller = new AbortController();
  const res = await fetch(`${base}/api/overlay/live?token=${TOKEN}`, { signal: controller.signal });
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();

  const events: { type: string; [k: string]: unknown }[] = [];
  let buffer = '';
  let started = false;
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    while (!events.some((e) => e.type === 'replay-end') || events.at(-1)?.type !== 'summary') {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      for (let i = buffer.indexOf('\n\n'); i !== -1; i = buffer.indexOf('\n\n')) {
        const data = buffer.slice(0, i).split('\n').find((l) => l.startsWith('data: '));
        buffer = buffer.slice(i + 2);
        if (data) events.push(JSON.parse(data.slice(6)));
      }
      if (!started) {
        started = true;
        const r = await post('/api/admin/replay', { ...PERIOD, kinds: ['expense'], intervalMs: 200, label: 'тест' });
        assert.equal((await r.json()).started, true);
      }
    }
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }

  const types = events.map((e) => e.type);
  const start = types.indexOf('replay-start');
  assert.deepEqual(types.slice(start), [
    'replay-start',
    'summary',
    'expense',
    'summary',
    'expense',
    'summary',
    'replay-end',
    'summary',
  ]);
  const balances = events.slice(start).filter((e) => e.type === 'summary').map((e) => (e.summary as { balance: number }).balance);
  // 950 ₽ на начало → −350 → −890 → снова настоящий баланс
  assert.deepEqual(balances, [95_000, 60_000, -29_000, db.getSummary().balance]);
  const shown = events.filter((e) => e.type === 'expense');
  assert.deepEqual(shown.map((e) => e.message), ['Шаурма', 'VPS']);
  assert.ok(shown.every((e) => e.replay === true && typeof e.showMs === 'number'));
  assert.equal(db.getSummary().spent, 129_000, 'база не изменилась');
  await app.close();
  db.close();
});

test('стоп сразу возвращает реальный баланс', async () => {
  const { db, app, post } = await setup();
  await post('/api/admin/replay', { ...PERIOD, kinds: ['expense'], intervalMs: 30_000 });
  const stop = await (await post('/api/admin/replay/stop')).json();
  assert.equal(stop.stopped, true);
  assert.equal((await (await post('/api/admin/replay/stop')).json()).stopped, false);
  await app.close();
  db.close();
});

test('неверный период и без входа — отказ', async () => {
  const { db, app, base, post } = await setup();
  assert.equal((await post('/api/admin/replay', { from: 'вчера', to: PERIOD.to, kinds: ['expense'], intervalMs: 3000 })).status, 400);
  assert.equal((await post('/api/admin/replay', { from: PERIOD.to, to: PERIOD.from, kinds: ['expense'], intervalMs: 3000 })).status, 400);
  assert.equal((await post('/api/admin/replay', { ...PERIOD, kinds: ['expense'], intervalMs: 10 })).status, 400);
  const anon = await fetch(`${base}/api/admin/replay`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...PERIOD, kinds: ['expense'], intervalMs: 3000 }),
  });
  assert.equal(anon.status, 401);
  await app.close();
  db.close();
});
