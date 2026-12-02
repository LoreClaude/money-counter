// Настройки читаются из переменных окружения, а не хранятся в коде.
// Так секреты (пароли, ключи) никогда не попадут в репозиторий.

import { isPasswordHash } from './password.ts';

export interface Config {
  host: string;
  port: number;
  dbPath: string;
  /** Хеш пароля админки (npm run hash-password). null — админка выключена. */
  adminPasswordHash: string | null;
  /** true, если перед сервисом стоит Caddy: тогда IP посетителя берётся из X-Forwarded-For. */
  trustProxy: boolean;
  /** Сколько ежедневных копий базы хранить. 0 — автобэкап выключен. */
  backupKeep: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.PORT ?? 8767);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`PORT должен быть числом от 1 до 65535, а не "${env.PORT}"`);
  }

  const adminPasswordHash = env.ADMIN_PASSWORD_HASH?.trim() || null;
  if (adminPasswordHash && !isPasswordHash(adminPasswordHash)) {
    throw new Error('ADMIN_PASSWORD_HASH задан неверно. Сгенерируйте его: npm run hash-password');
  }

  return {
    host: env.HOST ?? '127.0.0.1',
    port,
    dbPath: env.DB_PATH ?? './data/money.db',
    adminPasswordHash,
    trustProxy: env.TRUST_PROXY === 'true',
    backupKeep: Math.max(0, Math.floor(Number(env.BACKUP_KEEP ?? 14)) || 0),
  };
}
