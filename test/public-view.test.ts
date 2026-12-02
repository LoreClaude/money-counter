import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildApp } from '../src/app.ts';
import { MoneyDb } from '../src/db.ts';

test('GET /api/state: публичные данные без внутренних полей', async () => {
  const db = new MoneyDb(':memory:');
  db.addOperation({ kind: 'donation', amount: 4900, donorName: 'Lore', message: 'Привет', source: 'cloudtips', externalId: 'secret-id' });
  db.addOperation({ kind: 'expense', amount: 35_000, category: 'food', message: 'шаурма' });
  const app = await buildApp(db);

  const res = await app.inject({ method: 'GET', url: '/api/state' });
  assert.equal(res.statusCode, 200);
  const state = res.json();
  assert.equal(state.summary.balance, 4900 - 35_000);
  assert.equal(state.feed.length, 2);
  assert.equal(state.donations.length, 1);
  assert.equal(state.leaderboard[0].name, 'Lore');
  assert.equal(state.feed.find((o: { kind: string }) => o.kind === 'expense').categoryLabel, 'Еда');
  assert.doesNotMatch(res.body, /secret-id|cloudtips|externalId|source/);

  await app.close();
  db.close();
});

test('скрытое модератором сообщение не уходит наружу', async () => {
  const db = new MoneyDb(':memory:');
  const op = db.addOperation({ kind: 'donation', amount: 100, donorName: 'spam', message: 'казино-ссылка' });
  db.setHidden(op!.id, true);
  const app = await buildApp(db);

  const res = await app.inject({ method: 'GET', url: '/api/state' });
  assert.doesNotMatch(res.body, /казино-ссылка/);
  assert.equal(res.json().donations[0].message, null);
  assert.equal(res.json().summary.donated, 100);

  await app.close();
  db.close();
});

test('донат без имени показывается как «Аноним»', async () => {
  const db = new MoneyDb(':memory:');
  db.addOperation({ kind: 'donation', amount: 100, donorName: '   ' });
  const app = await buildApp(db);
  const res = await app.inject({ method: 'GET', url: '/api/state' });
  assert.equal(res.json().donations[0].name, 'Аноним');
  await app.close();
  db.close();
});

test('на сайт уходит очищенный текст, в базе остаётся оригинал', async () => {
  const db = new MoneyDb(':memory:');
  db.addOperation({ kind: 'donation', amount: 100, donorName: 'мудак', message: 'заходи на casino.ru, сука' });
  const app = await buildApp(db);
  const state = (await app.inject({ method: 'GET', url: '/api/state' })).json();
  assert.equal(state.donations[0].name, '***');
  assert.equal(state.donations[0].message, 'заходи на [ссылка], ***');
  assert.equal(state.leaderboard[0].name, '***');
  assert.doesNotMatch(JSON.stringify(state), /casino|мудак|сука/);
  assert.equal(db.listDonations()[0]?.message, 'заходи на casino.ru, сука');
  await app.close();
  db.close();
});
