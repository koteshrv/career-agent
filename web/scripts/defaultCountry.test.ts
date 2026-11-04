import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultCountry } from '../src/lib/defaultCountry.ts';

test('an explicit pick always wins, Anywhere included', () => {
  assert.equal(defaultCountry({ param: 'US', served: 'IN', geo: 'IN' }), 'US');
  assert.equal(defaultCountry({ anywhere: true, served: 'IN', geo: 'IN' }), '');
});
test('API answer, then IP, then India', () => {
  assert.equal(defaultCountry({ served: 'de', geo: 'IN' }), 'DE');
  assert.equal(defaultCountry({ geo: 'gb' }), 'GB');
  assert.equal(defaultCountry({ geo: 'XX' }), 'IN');
  assert.equal(defaultCountry({ geo: null }), 'IN');
});
