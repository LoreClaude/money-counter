// Превращает пароль админки в хеш для переменной ADMIN_PASSWORD_HASH.
//
//   npm run hash-password
//
// Пароль спрашивается в терминале и при вводе не отображается (видны только «*»),
// в историю команд он не попадает. Готовая строка печатается в stdout,
// подсказки — в stderr, поэтому вывод можно сразу дописать в файл:
//
//   node scripts/hash-password.ts >> .env

import { createInterface } from 'node:readline/promises';
import { hashPassword } from '../src/password.ts';

// Если ввод не с клавиатуры (например, через pipe), читаем его построчно.
let pipedLines: AsyncIterator<string> | undefined;

/** Читает строку, не показывая вводимые символы. */
async function askHidden(question: string): Promise<string> {
  const { stdin, stderr } = process;
  stderr.write(question);

  if (!stdin.isTTY) {
    pipedLines ??= createInterface({ input: stdin, terminal: false })[Symbol.asyncIterator]();
    const next = await pipedLines.next();
    stderr.write('\n');
    return next.done ? '' : next.value;
  }

  return new Promise((resolve, reject) => {
    let value = '';
    stdin.setRawMode(true);
    stdin.setEncoding('utf8');
    stdin.resume();

    const finish = (error?: Error) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off('data', onData);
      stderr.write('\n');
      if (error) reject(error);
      else resolve(value);
    };

    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') return finish();
        if (ch === '\u0003') return finish(new Error('Отменено'));
        if (ch === '\u007f' || ch === '\b') {
          if (value.length > 0) {
            value = value.slice(0, -1);
            stderr.write('\b \b');
          }
          continue;
        }
        if (ch >= ' ') {
          value += ch;
          stderr.write('*');
        }
      }
    };
    stdin.on('data', onData);
  });
}

try {
  const password = await askHidden('Пароль для админки (от 12 символов): ');
  if (password.length < 12) {
    console.error('Слишком короткий пароль: нужно хотя бы 12 символов.');
    process.exit(1);
  }
  const again = await askHidden('Повторите пароль: ');
  if (again !== password) {
    console.error('Пароли не совпадают.');
    process.exit(1);
  }
  console.log(`ADMIN_PASSWORD_HASH=${hashPassword(password)}`);
  console.error('Готово: строка выше — это хеш, сам пароль нигде не сохранён.');
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
