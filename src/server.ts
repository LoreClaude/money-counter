// Точка входа: читаем настройки, открываем базу, запускаем веб-сервер
// и (если настроено) приём донатов из CloudTips.

import { buildApp } from './app.ts';
import { scheduleBackups } from './backup.ts';
import { loadConfig } from './config.ts';
import { MoneyDb } from './db.ts';
import { LiveHub } from './live.ts';
import { Moderator } from './moderation.ts';
import { Announcer } from './overlay.ts';
import { CloudTipsListener } from './providers/cloudtips.ts';

const config = loadConfig();
const db = new MoneyDb(config.dbPath);
const moderator = new Moderator(config.moderation);
const hub = new LiveHub();
const announcer = new Announcer(db, hub, moderator);

let cloudtips: CloudTipsListener | null = null;

const app = await buildApp(db, {
  logger: true,
  adminPasswordHash: config.adminPasswordHash,
  trustProxy: config.trustProxy,
  overlayToken: config.overlayToken,
  donateUrl: config.donateUrl,
  hub,
  announcer,
  moderator,
  providerStatus: () => ({
    moderation: config.moderation,
    cloudtips: cloudtips?.status ?? { enabled: false },
  }),
});

const stopBackups =
  config.backupKeep > 0 ? scheduleBackups(config.dbPath, config.backupKeep, app.log) : () => {};

if (!config.adminPasswordHash) {
  app.log.warn('ADMIN_PASSWORD_HASH не задан — вход в админку выключен. Сгенерируйте: npm run hash-password');
}

if (config.cloudtipsWidgetId) {
  cloudtips = new CloudTipsListener({
    widgetId: config.cloudtipsWidgetId,
    db,
    moderator,
    onDonation: (op) => announcer.operationAdded(op),
    log: {
      info: (m) => app.log.info(m),
      warn: (m) => app.log.warn(m),
      error: (m) => app.log.error(m),
    },
  });
  cloudtips.start();
} else {
  app.log.info('CLOUDTIPS_WIDGET не задан — донаты из CloudTips не принимаются (только ручной ввод)');
}

// Аккуратное выключение: по сигналу остановки (Ctrl+C или docker stop)
// дожидаемся текущих запросов и закрываем базу, чтобы ничего не потерять.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    stopBackups();
    await cloudtips?.stop();
    await app.close();
    db.close();
    process.exit(0);
  });
}

await app.listen({ host: config.host, port: config.port });
