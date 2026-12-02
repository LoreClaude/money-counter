import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { isBackupDue, listBackups, makeBackup, pruneBackups } from '../src/backup.ts';
import { MoneyDb } from '../src/db.ts';

function tempDb() {
  const dir = mkdtempSync(join(tmpdir(), 'money-backup-'));
  const path = join(dir, 'money.db');
  const db = new MoneyDb(path);
  db.addOperation({ kind: 'donation', amount: 4900, donorName: 'Lore' });
  return { dir, path, db };
}

test('копия базы содержит данные', () => {
  const { dir, path, db } = tempDb();
  const file = makeBackup(path);
  const copy = new MoneyDb(file);
  assert.equal(copy.getSummary().donated, 4900);
  copy.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

test('хранятся только последние N копий', () => {
  const { dir, path, db } = tempDb();
  for (let day = 1; day <= 5; day++) makeBackup(path, new Date(`2026-12-0${day}T04:00:00Z`));
  const removed = pruneBackups(path, 3);
  assert.equal(removed.length, 2);
  const left = listBackups(path).map((f) => basename(f));
  assert.deepEqual(left, ['money-2026-12-05T04-00-00Z.db', 'money-2026-12-04T04-00-00Z.db', 'money-2026-12-03T04-00-00Z.db']);
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

test('новая копия нужна, если последней больше суток', () => {
  const { dir, path, db } = tempDb();
  assert.equal(isBackupDue(path), true, 'копий ещё нет');
  const file = makeBackup(path);
  assert.equal(isBackupDue(path), false, 'только что сделали');
  const twoDaysAgo = (Date.now() - 2 * 86_400_000) / 1000;
  utimesSync(file, twoDaysAgo, twoDaysAgo);
  assert.equal(isBackupDue(path), true, 'копия устарела');
  db.close();
  rmSync(dir, { recursive: true, force: true });
});
