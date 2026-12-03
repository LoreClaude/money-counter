// Настройки читаются из переменных окружения, а не хранятся в коде.
// Так секреты (пароли, ключи) никогда не попадут в репозиторий.

import { type ModerationMode, parseModerationMode } from './moderation.ts';
import { isPasswordHash } from './password.ts';
import { parseWidgetId } from './providers/cloudtips.ts';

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
  /** Секретный токен оверлеев. null — сгенерировать и хранить в базе (меняется из админки). */
  overlayToken: string | null;
  /** ID виджета уведомлений CloudTips. null — приём донатов из CloudTips выключен. */
  cloudtipsWidgetId: string | null;
  /** Режим автомодерации имён и сообщений. */
  moderation: ModerationMode;
  /** Ссылка для кнопки «Подогреть» (страница оплаты доната). null — кнопки нет. */
  donateUrl: string | null;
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
    overlayToken: overlayToken(env.OVERLAY_TOKEN),
    cloudtipsWidgetId: parseWidgetId(env.CLOUDTIPS_WIDGET),
    moderation: parseModerationMode(env.MODERATION),
    donateUrl: parseDonateUrl(env.DONATE_URL),
  };
}

/**
 * Ссылка на страницу доната, например https://pay.cloudtips.ru/p/xxxxxxxx.
 * Принимаем только https: ссылка попадает на публичную страницу,
 * и подсунуть туда javascript: или http-адрес не должно быть возможно.
 */
export function parseDonateUrl(value: string | undefined): string | null {
  const raw = value?.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`DONATE_URL: это не ссылка: "${raw}"`);
  }
  if (url.protocol !== 'https:') throw new Error('DONATE_URL: нужна ссылка, начинающаяся с https://');
  return url.href;
}

function overlayToken(value: string | undefined): string | null {
  const token = value?.trim();
  if (!token) return null;
  if (token.length < 16) throw new Error('OVERLAY_TOKEN слишком короткий: нужно хотя бы 16 символов');
  return token;
}
