import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildApp } from '../src/app.ts';
import { loadConfig, parseDonateUrl } from '../src/config.ts';
import { MoneyDb } from '../src/db.ts';

test('DONATE_URL: принимается только https-ссылка', () => {
  assert.equal(parseDonateUrl('https://pay.cloudtips.ru/p/257b9d2a'), 'https://pay.cloudtips.ru/p/257b9d2a');
  assert.equal(parseDonateUrl('  https://pay.cloudtips.ru/p/abc  '), 'https://pay.cloudtips.ru/p/abc');
  assert.equal(parseDonateUrl(''), null);
  assert.equal(parseDonateUrl(undefined), null);
  for (const bad of ['javascript:alert(1)', 'http://pay.cloudtips.ru/p/abc', 'pay.cloudtips.ru/p/abc', 'не ссылка']) {
    assert.throws(() => parseDonateUrl(bad), bad);
  }
});

test('DONATE_URL читается из окружения', () => {
  assert.equal(loadConfig({ DONATE_URL: 'https://pay.cloudtips.ru/p/xyz' }).donateUrl, 'https://pay.cloudtips.ru/p/xyz');
  assert.equal(loadConfig({}).donateUrl, null);
});

test('ссылка для кнопки «Подогреть» приходит странице, без неё — null', async () => {
  const db = new MoneyDb(':memory:');
  const withLink = await buildApp(db, { donateUrl: 'https://pay.cloudtips.ru/p/xyz' });
  assert.equal((await withLink.inject({ url: '/api/state' })).json().donateUrl, 'https://pay.cloudtips.ru/p/xyz');
  await withLink.close();

  const without = await buildApp(db);
  assert.equal((await without.inject({ url: '/api/state' })).json().donateUrl, null);
  await without.close();
  db.close();
});

test('на странице есть место под кнопку «Подогреть»', async () => {
  const db = new MoneyDb(':memory:');
  const app = await buildApp(db);
  const html = (await app.inject({ url: '/' })).body;
  assert.match(html, /data-donate/);
  assert.match(html, /Подогреть/);
  await app.close();
  db.close();
});
