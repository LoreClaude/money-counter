// База данных — один файл SQLite. Встроенный в Node.js модуль node:sqlite
// не требует ни отдельного сервера, ни сторонних библиотек.
//
// Все суммы храним в КОПЕЙКАХ целыми числами: 49 ₽ = 4900.
// Дробные числа в компьютере считаются с погрешностью (0.1 + 0.2 = 0.30000000000000004),
// а с деньгами так нельзя.

import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// donation — деньги от зрителей, topup — свои деньги (в лидеры не попадают),
// expense — списание.
export type OperationKind = 'donation' | 'topup' | 'expense';

export interface Operation {
  id: number;
  kind: OperationKind;
  amount: number; // копейки, всегда > 0; знак определяется kind
  donorName: string | null; // для пополнений
  message: string | null; // сообщение донатера или комментарий к списанию
  category: string | null; // для списаний
  source: string; // 'manual', 'cloudtips', ...
  externalId: string | null; // id у провайдера, защищает от дублей
  hidden: boolean;
  createdAt: string; // ISO-время в UTC
}

export interface NewOperation {
  kind: OperationKind;
  amount: number;
  donorName?: string | null;
  message?: string | null;
  category?: string | null;
  source?: string;
  externalId?: string | null;
  createdAt?: string;
  hidden?: boolean;
}

export interface LeaderboardEntry {
  name: string;
  total: number; // копейки
  count: number;
}

export interface Summary {
  balance: number;
  donated: number; // от зрителей
  toppedUp: number; // свои деньги
  spent: number;
  donationCount: number;
}

// Миграции: каждая строка массива — шаг изменения схемы базы.
// Номер последнего применённого шага хранится в PRAGMA user_version,
// поэтому при обновлении сервиса база сама дотягивается до новой версии.
const MIGRATIONS: string[] = [
  `CREATE TABLE operations (
     id          INTEGER PRIMARY KEY,
     kind        TEXT    NOT NULL CHECK (kind IN ('donation', 'expense')),
     amount      INTEGER NOT NULL CHECK (amount > 0),
     donor_name  TEXT,
     message     TEXT,
     category    TEXT,
     source      TEXT    NOT NULL DEFAULT 'manual',
     external_id TEXT,
     hidden      INTEGER NOT NULL DEFAULT 0,
     created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
   );
   CREATE UNIQUE INDEX operations_source_external_id
     ON operations (source, external_id) WHERE external_id IS NOT NULL;
   CREATE INDEX operations_created_at ON operations (created_at);`,

  // 2: новый тип операции «свои деньги» и таблица сессий админки.
  // SQLite не умеет менять CHECK у готовой таблицы, поэтому пересоздаём её
  // и переносим данные — стандартный приём для SQLite.
  `CREATE TABLE operations_new (
     id          INTEGER PRIMARY KEY,
     kind        TEXT    NOT NULL CHECK (kind IN ('donation', 'topup', 'expense')),
     amount      INTEGER NOT NULL CHECK (amount > 0),
     donor_name  TEXT,
     message     TEXT,
     category    TEXT,
     source      TEXT    NOT NULL DEFAULT 'manual',
     external_id TEXT,
     hidden      INTEGER NOT NULL DEFAULT 0,
     created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
   );
   INSERT INTO operations_new SELECT * FROM operations;
   DROP TABLE operations;
   ALTER TABLE operations_new RENAME TO operations;
   CREATE UNIQUE INDEX operations_source_external_id
     ON operations (source, external_id) WHERE external_id IS NOT NULL;
   CREATE INDEX operations_created_at ON operations (created_at);

   CREATE TABLE sessions (
     token_hash TEXT PRIMARY KEY,
     expires_at INTEGER NOT NULL
   );`,

  // 3: настройки сервиса (например, секретный токен оверлеев).
  `CREATE TABLE settings (
     key   TEXT PRIMARY KEY,
     value TEXT NOT NULL
   );`,
];

export class MoneyDb {
  readonly #db: DatabaseSync;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.#db = new DatabaseSync(path);
    // WAL — режим, в котором чтение не ждёт записи: страница не «подвиснет»,
    // пока в базу добавляется донат.
    this.#db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    this.#migrate();
  }

  #migrate(): void {
    const { user_version: current } = this.#db.prepare('PRAGMA user_version').get() as {
      user_version: number;
    };
    for (let v = current; v < MIGRATIONS.length; v++) {
      this.#db.exec('BEGIN');
      try {
        this.#db.exec(MIGRATIONS[v]!);
        this.#db.exec(`PRAGMA user_version = ${v + 1}`);
        this.#db.exec('COMMIT');
      } catch (err) {
        this.#db.exec('ROLLBACK');
        throw err;
      }
    }
  }

  /** Добавляет операцию. Возвращает null, если такая (source, externalId) уже есть. */
  addOperation(op: NewOperation): Operation | null {
    if (!Number.isInteger(op.amount) || op.amount <= 0) {
      throw new Error('Сумма должна быть целым положительным числом копеек');
    }
    const row = this.#db
      .prepare(
        `INSERT INTO operations (kind, amount, donor_name, message, category, source, external_id, hidden, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))
         ON CONFLICT DO NOTHING
         RETURNING *`,
      )
      .get(
        op.kind,
        op.amount,
        cleanText(op.donorName),
        cleanText(op.message),
        op.category ?? null,
        op.source ?? 'manual',
        op.externalId ?? null,
        op.hidden ? 1 : 0,
        op.createdAt ?? null,
      );
    return row ? toOperation(row) : null;
  }

  getOperation(id: number): Operation | null {
    const row = this.#db.prepare('SELECT * FROM operations WHERE id = ?').get(id);
    return row ? toOperation(row) : null;
  }

  /** Удалить операцию целиком (например, ошибочно введённую). */
  deleteOperation(id: number): boolean {
    return this.#db.prepare('DELETE FROM operations WHERE id = ?').run(id).changes > 0;
  }

  // ── Настройки ──────────────────────────────────────────

  getSetting(key: string): string | null {
    const row = this.#db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  setSetting(key: string, value: string): void {
    this.#db
      .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }

  // ── Сессии админки ─────────────────────────────────────
  // В базе лежит не сам токен из cookie, а его хеш: даже если файл базы
  // утечёт, войти по нему не получится.

  createSession(tokenHash: string, expiresAt: number): void {
    this.#db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
    this.#db.prepare('INSERT INTO sessions (token_hash, expires_at) VALUES (?, ?)').run(tokenHash, expiresAt);
  }

  isSessionValid(tokenHash: string): boolean {
    const row = this.#db.prepare('SELECT expires_at FROM sessions WHERE token_hash = ?').get(tokenHash) as
      | { expires_at: number }
      | undefined;
    return row !== undefined && row.expires_at > Date.now();
  }

  deleteSession(tokenHash: string): void {
    this.#db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
  }

  /** Скрыть или вернуть сообщение. Деньги при этом остаются в балансе. */
  setHidden(id: number, hidden: boolean): boolean {
    const result = this.#db.prepare('UPDATE operations SET hidden = ? WHERE id = ?').run(hidden ? 1 : 0, id);
    return result.changes > 0;
  }

  getSummary(): Summary {
    const row = this.#db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN kind = 'donation' THEN amount END), 0) AS donated,
           COALESCE(SUM(CASE WHEN kind = 'topup'    THEN amount END), 0) AS toppedUp,
           COALESCE(SUM(CASE WHEN kind = 'expense'  THEN amount END), 0) AS spent,
           COUNT(CASE WHEN kind = 'donation' THEN 1 END) AS donationCount
         FROM operations`,
      )
      .get() as { donated: number; toppedUp: number; spent: number; donationCount: number };
    return {
      balance: row.donated + row.toppedUp - row.spent,
      donated: row.donated,
      toppedUp: row.toppedUp,
      spent: row.spent,
      donationCount: row.donationCount,
    };
  }

  listOperations(limit = 50, offset = 0): Operation[] {
    return this.#db
      .prepare('SELECT * FROM operations ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?')
      .all(limit, offset)
      .map(toOperation);
  }

  /** Баланс на момент `before` (ISO-время): всё, что было строго раньше. */
  balanceBefore(before: string): number {
    const row = this.#db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN kind = 'expense' THEN -amount ELSE amount END), 0) AS balance
         FROM operations WHERE created_at < ?`,
      )
      .get(before) as { balance: number };
    return row.balance;
  }

  /** Операции за период [from, to) в хронологическом порядке, только указанных видов. */
  listOperationsBetween(from: string, to: string, kinds: OperationKind[], limit = 1000): Operation[] {
    if (kinds.length === 0) return [];
    const placeholders = kinds.map(() => '?').join(', ');
    return this.#db
      .prepare(
        `SELECT * FROM operations
         WHERE created_at >= ? AND created_at < ? AND kind IN (${placeholders})
         ORDER BY created_at ASC, id ASC LIMIT ?`,
      )
      .all(from, to, ...kinds, limit)
      .map(toOperation);
  }

  listDonations(limit = 100): Operation[] {
    return this.#db
      .prepare(
        `SELECT * FROM operations WHERE kind = 'donation'
         ORDER BY created_at DESC, id DESC LIMIT ?`,
      )
      .all(limit)
      .map(toOperation);
  }

  /** Таблица лидеров: кто суммарно поддержал больше всех. */
  getLeaderboard(limit = 10): LeaderboardEntry[] {
    return this.#db
      .prepare(
        `SELECT donor_name AS name, SUM(amount) AS total, COUNT(*) AS count, MAX(created_at) AS last
         FROM operations
         WHERE kind = 'donation' AND donor_name IS NOT NULL AND donor_name <> ''
         GROUP BY donor_name
         ORDER BY total DESC, last ASC
         LIMIT ?`,
      )
      .all(limit)
      .map((row) => ({ name: String(row.name), total: Number(row.total), count: Number(row.count) }));
  }

  close(): void {
    this.#db.close();
  }
}

/** Обрезает пробелы по краям; пустую строку превращает в null. */
function cleanText(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function toOperation(row: Record<string, unknown>): Operation {
  return {
    id: Number(row.id),
    kind: row.kind as OperationKind,
    amount: Number(row.amount),
    donorName: (row.donor_name as string | null) ?? null,
    message: (row.message as string | null) ?? null,
    category: (row.category as string | null) ?? null,
    source: String(row.source),
    externalId: (row.external_id as string | null) ?? null,
    hidden: Number(row.hidden) === 1,
    createdAt: String(row.created_at),
  };
}
