// Заполняет ОТДЕЛЬНУЮ демо-базу выдуманными операциями, чтобы показать дизайн.
// Настоящую базу (data/money.db) не трогает.
//
//   node scripts/seed-demo.ts [путь]   (по умолчанию ./data/demo.db)

import { rmSync } from 'node:fs';
import { MoneyDb, type NewOperation } from '../src/db.ts';

const path = process.argv[2] ?? './data/demo.db';
if (/money\.db$/.test(path)) {
  throw new Error('Демо-данные нельзя заливать в боевую базу money.db');
}
for (const suffix of ['', '-wal', '-shm']) rmSync(path + suffix, { force: true });

const db = new MoneyDb(path);
const now = Date.now();
const daysAgo = (d: number, h = 12) => new Date(now - d * 86_400_000 - h * 3_600_000).toISOString();
const rub = (r: number) => Math.round(r * 100);

const ops: NewOperation[] = [
  { kind: 'topup', amount: rub(5000), message: 'Стартовый капитал: всё, что было накоплено к запуску', createdAt: daysAgo(30) },
  { kind: 'expense', amount: rub(25000), category: 'housing', message: 'Квартира за ноябрь', createdAt: daysAgo(29) },
  { kind: 'topup', amount: rub(30000), message: 'Остаток финансовой подушки', createdAt: daysAgo(29, 2) },
  { kind: 'expense', amount: rub(2190), category: 'services', message: 'Подписка на нейросеть', createdAt: daysAgo(27) },
  { kind: 'donation', amount: rub(500), donorName: 'vibe_coder', message: 'Первый донат! Удачи каналу', createdAt: daysAgo(25) },
  { kind: 'expense', amount: rub(350), category: 'food', message: 'Шаурма', createdAt: daysAgo(24) },
  { kind: 'donation', amount: rub(1500), donorName: 'Маша из Казани', message: 'Жду выпуск про деплой', createdAt: daysAgo(22) },
  { kind: 'expense', amount: rub(4200), category: 'food', message: 'Продукты на неделю', createdAt: daysAgo(21) },
  { kind: 'donation', amount: rub(100), donorName: 'tester', message: '<script>alert("взлом")</script> — проверка на XSS', createdAt: daysAgo(19) },
  { kind: 'expense', amount: rub(890), category: 'services', message: 'VPS за месяц', createdAt: daysAgo(18) },
  { kind: 'donation', amount: rub(3000), donorName: 'vibe_coder', message: 'Ещё немного на шаурму', createdAt: daysAgo(15) },
  { kind: 'expense', amount: rub(6990), category: 'hardware', message: 'Микрофон, старый хрипел', createdAt: daysAgo(14) },
  { kind: 'donation', amount: rub(49), donorName: 'Lore', message: 'Claude, меня слышно?', createdAt: daysAgo(12) },
  { kind: 'donation', amount: rub(777), donorName: 'Аноним', createdAt: daysAgo(10) },
  { kind: 'expense', amount: rub(3800), category: 'food', message: 'Продукты на неделю', createdAt: daysAgo(7) },
  { kind: 'donation', amount: rub(2500), donorName: 'Дед_инсайд', message: 'Сделай уже выпуск про оверлеи', createdAt: daysAgo(5) },
  { kind: 'expense', amount: rub(1200), category: 'other', message: 'Такси до серверной (шутка, до магазина)', createdAt: daysAgo(3) },
  { kind: 'donation', amount: rub(10000), donorName: 'Маша из Казани', message: 'На месяц жизни канала', createdAt: daysAgo(1) },
  { kind: 'expense', amount: rub(350), category: 'food', message: 'Шаурма (традиция)', createdAt: daysAgo(0, 2) },
];

for (const op of ops) db.addOperation(op);

// Одно сообщение «скрыто модератором»: в ленте его не видно, а деньги учтены.
const spam = db.addOperation({
  kind: 'donation',
  amount: rub(50),
  donorName: 'spam_bot',
  message: 'Заходи на мой-казино.example',
  createdAt: daysAgo(2),
});
if (spam) db.setHidden(spam.id, true);

console.log(`Демо-база ${path}:`, db.getSummary());
db.close();
