import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseRubles } from '../src/money.ts';

test('рубли из формы → копейки', () => {
  assert.equal(parseRubles('350'), 35_000);
  assert.equal(parseRubles('350,5'), 35_050);
  assert.equal(parseRubles('350.05'), 35_005);
  assert.equal(parseRubles('1 200'), 120_000);
  assert.equal(parseRubles('1 200 ₽'), 120_000);
  assert.equal(parseRubles(49), 4900);
  assert.equal(parseRubles('0,01'), 1);
});

test('мусор и опасные суммы отклоняются', () => {
  for (const bad of ['', '0', '0,00', '-5', 'abc', '1,234', '1.2.3', '1e5', '10000001', null, undefined, {}, NaN, Infinity]) {
    assert.equal(parseRubles(bad), null, `должно отклониться: ${String(bad)}`);
  }
});
