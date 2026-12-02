import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MoneyDb } from '../src/db.ts';

test('пустая база: баланс ноль', () => {
  const db = new MoneyDb(':memory:');
  assert.deepEqual(db.getSummary(), { balance: 0, donated: 0, toppedUp: 0, spent: 0, donationCount: 0 });
  db.close();
});

test('баланс = пополнения − списания', () => {
  const db = new MoneyDb(':memory:');
  db.addOperation({ kind: 'donation', amount: 4900, donorName: 'Lore', message: 'Claude, меня слышно?' });
  db.addOperation({ kind: 'donation', amount: 100_000, donorName: 'Аноним' });
  db.addOperation({ kind: 'expense', amount: 35_000, category: 'food', message: 'шаурма' });
  assert.deepEqual(db.getSummary(), { balance: 69_900, donated: 104_900, toppedUp: 0, spent: 35_000, donationCount: 2 });
  db.close();
});

test('один и тот же донат от провайдера не засчитывается дважды', () => {
  const db = new MoneyDb(':memory:');
  const first = db.addOperation({ kind: 'donation', amount: 4900, source: 'cloudtips', externalId: 'abc' });
  const again = db.addOperation({ kind: 'donation', amount: 4900, source: 'cloudtips', externalId: 'abc' });
  assert.ok(first);
  assert.equal(again, null);
  assert.equal(db.getSummary().donated, 4900);
  db.close();
});

test('ручные операции без externalId не считаются дублями', () => {
  const db = new MoneyDb(':memory:');
  db.addOperation({ kind: 'expense', amount: 100, category: 'other' });
  db.addOperation({ kind: 'expense', amount: 100, category: 'other' });
  assert.equal(db.getSummary().spent, 200);
  db.close();
});

test('нулевые, отрицательные и дробные суммы отклоняются', () => {
  const db = new MoneyDb(':memory:');
  for (const amount of [0, -100, 10.5]) {
    assert.throws(() => db.addOperation({ kind: 'donation', amount }));
  }
  db.close();
});

test('лента: новые операции сверху', () => {
  const db = new MoneyDb(':memory:');
  db.addOperation({ kind: 'donation', amount: 100, createdAt: '2026-12-01T10:00:00.000Z' });
  db.addOperation({ kind: 'expense', amount: 50, createdAt: '2026-12-02T10:00:00.000Z' });
  const ops = db.listOperations();
  assert.deepEqual(
    ops.map((o) => o.kind),
    ['expense', 'donation'],
  );
  db.close();
});

test('лидеры: сумма по имени, больше — выше', () => {
  const db = new MoneyDb(':memory:');
  db.addOperation({ kind: 'donation', amount: 500, donorName: 'vibe_coder' });
  db.addOperation({ kind: 'donation', amount: 3000, donorName: ' vibe_coder ' }); // пробелы обрезаются
  db.addOperation({ kind: 'donation', amount: 1500, donorName: 'Маша' });
  db.addOperation({ kind: 'expense', amount: 99_999, category: 'food' }); // списания не в счёт
  assert.deepEqual(db.getLeaderboard(), [
    { name: 'vibe_coder', total: 3500, count: 2 },
    { name: 'Маша', total: 1500, count: 1 },
  ]);
  db.close();
});

test('скрытое сообщение остаётся в балансе', () => {
  const db = new MoneyDb(':memory:');
  const op = db.addOperation({ kind: 'donation', amount: 5000, donorName: 'spam', message: 'реклама' });
  assert.ok(op);
  assert.equal(db.setHidden(op.id, true), true);
  assert.equal(db.listDonations()[0]?.hidden, true);
  assert.equal(db.getSummary().balance, 5000);
  db.close();
});

test('миграция со старой версии базы сохраняет данные', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { DatabaseSync } = await import('node:sqlite');

  const dir = mkdtempSync(join(tmpdir(), 'money-'));
  const path = join(dir, 'old.db');
  // База «как после этапа 1»: только первая миграция и один донат.
  const old = new DatabaseSync(path);
  old.exec(`CREATE TABLE operations (
     id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('donation', 'expense')),
     amount INTEGER NOT NULL CHECK (amount > 0), donor_name TEXT, message TEXT, category TEXT,
     source TEXT NOT NULL DEFAULT 'manual', external_id TEXT, hidden INTEGER NOT NULL DEFAULT 0,
     created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')));
   CREATE UNIQUE INDEX operations_source_external_id ON operations (source, external_id) WHERE external_id IS NOT NULL;
   CREATE INDEX operations_created_at ON operations (created_at);
   INSERT INTO operations (kind, amount, donor_name, source, external_id) VALUES ('donation', 4900, 'Lore', 'cloudtips', 'x1');
   PRAGMA user_version = 1;`);
  old.close();

  const db = new MoneyDb(path);
  assert.equal(db.getSummary().donated, 4900);
  assert.ok(db.addOperation({ kind: 'topup', amount: 100 }), 'новый тип операции работает');
  assert.equal(db.addOperation({ kind: 'donation', amount: 4900, source: 'cloudtips', externalId: 'x1' }), null);
  db.close();
  rmSync(dir, { recursive: true, force: true });
});
