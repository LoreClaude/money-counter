import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MoneyDb, type Operation } from '../src/db.ts';
import { Moderator } from '../src/moderation.ts';
import { CloudTipsListener, parseNotification, parseWidgetId } from '../src/providers/cloudtips.ts';

// Настоящее уведомление из теста 2 декабря (лишние поля оформления убраны).
const REAL = {
  id: '6b104849441220dae022b5ca',
  duration: 9,
  title: 'Lore отправил 49.0₽.',
  comment: 'Claude, меня слышно?',
};

test('ссылка на виджет → ID', () => {
  assert.equal(parseWidgetId('https://stream.cloudtips.ru/n/AbcDEF12345'), 'AbcDEF12345');
  assert.equal(parseWidgetId('AbcDEF12345'), 'AbcDEF12345');
  assert.equal(parseWidgetId(''), null);
  assert.equal(parseWidgetId(undefined), null);
  assert.throws(() => parseWidgetId('https://evil.example/n/AbcDEF12345'));
  assert.throws(() => parseWidgetId('../../etc'));
});

test('разбор настоящего уведомления', () => {
  assert.deepEqual(parseNotification(REAL), {
    externalId: '6b104849441220dae022b5ca',
    name: 'Lore',
    amount: 4900,
    message: 'Claude, меня слышно?',
  });
});

test('разные варианты заголовка', () => {
  const cases: [string, string, number][] = [
    ['Маша из Казани отправила 1 500.50₽.', 'Маша из Казани', 150_050],
    ['vibe_coder отправил 100₽', 'vibe_coder', 10_000],
    ['Дед_инсайд отправил 2 500,0 ₽.', 'Дед_инсайд', 250_000],
    ['Иван отправил 10 руб.', 'Иван', 1000],
  ];
  for (const [title, name, amount] of cases) {
    const parsed = parseNotification({ id: 'x', title });
    assert.ok(parsed, title);
    assert.equal(parsed.name, name, title);
    assert.equal(parsed.amount, amount, title);
  }
});

test('нераспознанный формат → null, а не неверная сумма', () => {
  for (const n of [
    { id: 'x', title: 'Новый донат!' },
    { id: 'x', title: 'Lore sent 49 USD' },
    { id: 'x', title: 'Lore отправил ₽.' },
    { id: 'x', title: 'Lore отправил 0₽.' },
    { title: 'Lore отправил 49.0₽.' },
    { id: 'x' },
  ]) {
    assert.equal(parseNotification(n), null, JSON.stringify(n));
  }
});

function listener(db: MoneyDb, mode: 'filter' | 'hold' = 'filter') {
  const added: Operation[] = [];
  const warnings: string[] = [];
  const l = new CloudTipsListener({
    widgetId: 'test-widget-id',
    db,
    moderator: new Moderator(mode),
    onDonation: (op) => added.push(op),
    log: { info: () => {}, warn: (m) => warnings.push(m), error: () => {} },
  });
  return { l, added, warnings };
}

test('уведомление становится донатом, повтор не засчитывается', () => {
  const db = new MoneyDb(':memory:');
  const { l, added } = listener(db);
  assert.ok(l.handleNotification(REAL));
  assert.equal(l.handleNotification(REAL), null, 'повтор того же id');
  assert.equal(added.length, 1);
  const [op] = db.listDonations();
  assert.equal(op?.source, 'cloudtips');
  assert.equal(op?.externalId, REAL.id);
  assert.equal(db.getSummary().donated, 4900);
  db.close();
});

test('нераспознанное уведомление попадает в список «внести вручную»', () => {
  const db = new MoneyDb(':memory:');
  const { l, warnings } = listener(db);
  assert.equal(l.handleNotification({ id: 'y', title: 'Странный формат' }), null);
  assert.equal(l.status.unparsed[0]?.title, 'Странный формат');
  assert.equal(warnings.length, 1);
  assert.equal(db.getSummary().donated, 0);
  db.close();
});

test('режим hold: сообщение со ссылкой скрыто до проверки, деньги учтены', () => {
  const db = new MoneyDb(':memory:');
  const { l } = listener(db, 'hold');
  const op = l.handleNotification({ id: 'z', title: 'spam отправил 10₽.', comment: 'заходи на casino.ru' });
  assert.equal(op?.hidden, true);
  assert.equal(db.getSummary().donated, 1000);
  const clean = l.handleNotification({ id: 'w', title: 'Lore отправил 10₽.', comment: 'Удачи!' });
  assert.equal(clean?.hidden, false);
  db.close();
});
