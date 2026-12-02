import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanText, isProfane, Moderator, parseModerationMode } from '../src/moderation.ts';

test('ссылки заменяются', () => {
  const cases: [string, string][] = [
    ['заходи на https://casino.example/bonus', 'заходи на [ссылка]'],
    ['www.spam.com лучший', '[ссылка] лучший'],
    ['мой канал t.me/spamchannel', 'мой канал [ссылка]'],
    ['казино-777.ru и бонусы', '[ссылка] и бонусы'],
    ['сайт.рф/акция', '[ссылка]'],
    ['bit.ly/abc', '[ссылка]'],
  ];
  for (const [input, expected] of cases) assert.equal(cleanText(input).text, expected, input);
});

test('обычный текст со точками не считается ссылкой', () => {
  for (const ok of ['Отправил 49.0₽.', 'Т.е. всё ок', 'Версия 2.5 вышла', 'Удачи!Жду.Выпуск', 'node.js топ']) {
    assert.equal(cleanText(ok).changed, false, ok);
  }
});

test('мат ловится, в том числе замаскированный', () => {
  for (const bad of ['хуй', 'Нахуя', 'пиздец', 'Спиздил', 'ебать', 'заебал', 'выебон', 'блять', 'бля', 'сука',
    'пидор', 'мудак', 'долбоеб', 'х.у.й', 'п1здец'.replace('1', 'и'), 'xyй', 'хууууй', 'ёбаный', 'пиzдец', 'БЛЯДЬ', 'blyat', 'suka', 'pizdec', 'nahui']) {
    assert.equal(isProfane(bad), true, bad);
  }
});

test('обычные слова не задеваются', () => {
  for (const ok of ['себя', 'себе', 'небу', 'застрахуй', 'страховка', 'команда', 'мудрый', 'сукно', 'бляшка',
    'употреблять', 'хлеб', 'ребята', 'тебе', 'оскорбление', 'учебник', 'потребитель', 'Lore', 'vibe_coder', 'Шаурма',
    'ebook', 'eBay', 'hello', 'Pizza', 'subaru', 'happy']) {
    assert.equal(isProfane(ok), false, ok);
  }
});

test('фраза: мат → ***, остальное без изменений', () => {
  assert.deepEqual(cleanText('Ну ты и мудак, но канал огонь'), { text: 'Ну ты и ***, но канал огонь', changed: true });
  assert.deepEqual(cleanText('Удачи каналу!'), { text: 'Удачи каналу!', changed: false });
});

test('режимы модерации', () => {
  assert.equal(new Moderator('filter').show('иди на spam.ru'), 'иди на [ссылка]');
  assert.equal(new Moderator('off').show('иди на spam.ru'), 'иди на spam.ru');
  assert.equal(new Moderator('filter').shouldHold('spam.ru'), false);
  assert.equal(new Moderator('hold').shouldHold('Привет', 'spam.ru'), true);
  assert.equal(new Moderator('hold').shouldHold('Привет', null), false);
  assert.equal(parseModerationMode(undefined), 'filter');
  assert.throws(() => parseModerationMode('strict'));
});
