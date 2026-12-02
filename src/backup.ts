// Бэкап базы: раз в сутки сервис сам кладёт копию базы в папку backups
// рядом с базой и хранит последние N копий.
//
// Копия делается командой SQLite «VACUUM INTO»: она снимает целостный снимок
// даже во время работы, без остановки сервиса.

import { mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DAY_MS = 24 * 60 * 60 * 1000;
const NAME = /^money-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z\.db$/;

export function backupDir(dbPath: string): string {
  return join(dirname(dbPath), 'backups');
}

/** Делает одну копию базы. Возвращает путь к файлу копии. */
export function makeBackup(dbPath: string, now = new Date()): string {
  const dir = backupDir(dbPath);
  mkdirSync(dir, { recursive: true });
  const stamp = now.toISOString().replace(/\.\d+Z$/, 'Z').replaceAll(':', '-');
  const target = join(dir, `money-${stamp}.db`);
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    db.prepare('VACUUM INTO ?').run(target);
  } finally {
    db.close();
  }
  return target;
}

/** Список копий, новые первыми. */
export function listBackups(dbPath: string): string[] {
  const dir = backupDir(dbPath);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((n) => NAME.test(n))
    .sort()
    .reverse()
    .map((n) => join(dir, n));
}

/** Удаляет старые копии, оставляя `keep` последних. */
export function pruneBackups(dbPath: string, keep: number): string[] {
  const removed = listBackups(dbPath).slice(keep);
  for (const file of removed) rmSync(file, { force: true });
  return removed;
}

/** Нужна ли новая копия: если последней нет или ей больше суток. */
export function isBackupDue(dbPath: string, now = Date.now()): boolean {
  const [latest] = listBackups(dbPath);
  return latest === undefined || now - statSync(latest).mtimeMs >= DAY_MS;
}

/**
 * Запускает автобэкап: проверяет раз в час и делает копию, если прошли сутки.
 * Возвращает функцию остановки.
 */
export function scheduleBackups(
  dbPath: string,
  keep: number,
  log: { info: (msg: string) => void; error: (obj: unknown, msg: string) => void },
): () => void {
  const tick = () => {
    try {
      if (!isBackupDue(dbPath)) return;
      const file = makeBackup(dbPath);
      const removed = pruneBackups(dbPath, keep);
      log.info(`бэкап базы: ${file}${removed.length ? `, удалено старых: ${removed.length}` : ''}`);
    } catch (err) {
      log.error(err, 'бэкап базы не удался');
    }
  };
  tick();
  const timer = setInterval(tick, 60 * 60 * 1000);
  timer.unref();
  return () => clearInterval(timer);
}
