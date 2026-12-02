// Пароль админки нигде не хранится открытым текстом — только его «хеш»:
// необратимый отпечаток. При входе мы считаем отпечаток введённого пароля
// и сравниваем. scrypt специально медленный и прожорливый по памяти,
// поэтому перебирать пароли по украденному хешу очень дорого.
//
// Формат строки: scrypt:N:r:p:соль:хеш (соль и хеш — base64url).
// Без символа $, чтобы строку можно было спокойно положить в .env и Docker.

import { randomBytes, scrypt, scryptSync, timingSafeEqual } from 'node:crypto';

const N = 32_768;
const R = 8;
const P = 1;
const KEY_LENGTH = 32;
const MAX_MEM = 64 * 1024 * 1024;

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password.normalize('NFKC'), salt, KEY_LENGTH, { N, r: R, p: P, maxmem: MAX_MEM });
  return ['scrypt', N, R, P, salt.toString('base64url'), hash.toString('base64url')].join(':');
}

/** Асинхронно: пока считается хеш, сервер продолжает отвечать другим. */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split(':');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, saltB64, hashB64] = parts as [string, string, string, string, string, string];
  const expected = Buffer.from(hashB64, 'base64url');
  const actual = await new Promise<Buffer>((resolve, reject) =>
    scrypt(
      password.normalize('NFKC'),
      Buffer.from(saltB64, 'base64url'),
      expected.length,
      { N: Number(n), r: Number(r), p: Number(p), maxmem: MAX_MEM },
      (err, key) => (err ? reject(err) : resolve(key)),
    ),
  );
  // Сравнение за одинаковое время, чтобы по скорости ответа нельзя было
  // угадывать пароль по буквам.
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function isPasswordHash(value: string): boolean {
  return /^scrypt:\d+:\d+:\d+:[\w-]+:[\w-]+$/.test(value);
}
