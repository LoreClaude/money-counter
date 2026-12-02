import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildApp } from '../src/app.ts';
import { MoneyDb } from '../src/db.ts';

test('GET /api/summary отдаёт баланс из базы', async () => {
  const db = new MoneyDb(':memory:');
  db.addOperation({ kind: 'donation', amount: 4900, donorName: 'Lore' });
  const app = await buildApp(db);

  const res = await app.inject({ method: 'GET', url: '/api/summary' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { balance: 4900, donated: 4900, toppedUp: 0, spent: 0, donationCount: 1 });

  await app.close();
  db.close();
});

test('главная страница отдаётся', async () => {
  const db = new MoneyDb(':memory:');
  const app = await buildApp(db);

  const res = await app.inject({ method: 'GET', url: '/' });
  assert.equal(res.statusCode, 200);
  assert.match(res.headers['content-type'] as string, /text\/html/);
  assert.match(res.body, /id="balance"/);

  await app.close();
  db.close();
});
