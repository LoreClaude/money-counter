// Точка входа: читаем настройки, открываем базу, запускаем веб-сервер.

import { buildApp } from './app.ts';
import { scheduleBackups } from './backup.ts';
import { loadConfig } from './config.ts';
import { MoneyDb } from './db.ts';

const config = loadConfig();
const db = new MoneyDb(config.dbPath);
const app = await buildApp(db, {
  logger: true,
  adminPasswordHash: config.adminPasswordHash,
  trustProxy: config.trustProxy,
  overlayToken: config.overlayToken,
});

const stopBackups =
  config.backupKeep > 0 ? scheduleBackups(config.dbPath, config.backupKeep, app.log) : () => {};

if (!config.adminPasswordHash) {
  app.log.warn('ADMIN_PASSWORD_HASH не задан — вход в админку выключен. Сгенерируйте: npm run hash-password');
}

// Аккуратное выключение: по сигналу остановки (Ctrl+C или docker stop)
// дожидаемся текущих запросов и закрываем базу, чтобы ничего не потерять.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    stopBackups();
    await app.close();
    db.close();
    process.exit(0);
  });
}

await app.listen({ host: config.host, port: config.port });
