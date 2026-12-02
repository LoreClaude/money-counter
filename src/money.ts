// Разбор сумм, которые вводит человек: «350», «350,50», «1 200.5» → копейки.

const MAX_RUBLES = 10_000_000; // защита от опечатки «лишний ноль» и переполнения

export function parseRubles(input: unknown): number | null {
  let text: string;
  if (typeof input === 'number') text = String(input);
  else if (typeof input === 'string') text = input;
  else return null;

  // Убираем пробелы (в т.ч. неразрывные — их вставляет форматирование чисел) и «₽».
  text = text.replace(/[\s  ₽]/g, '').replace(',', '.');
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return null;

  const rubles = Number(match[1]);
  const kopecks = Number((match[2] ?? '').padEnd(2, '0'));
  const total = rubles * 100 + kopecks;
  if (total <= 0 || rubles > MAX_RUBLES) return null;
  return total;
}
