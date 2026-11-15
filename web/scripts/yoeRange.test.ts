import { test } from 'node:test';
import assert from 'node:assert/strict';
import { yoeRange } from '../src/lib/yoeRange.ts';

test('default range is total years rounded up, minus and plus 1', () => {
  assert.deepEqual(yoeRange({ totalExperienceYears: 4.3 }), { min: 4, max: 6 });
  assert.deepEqual(yoeRange({ totalExperienceYears: 4.4 }), { min: 4, max: 6 });
  assert.deepEqual(yoeRange({ totalExperienceYears: 0 }), { min: 0, max: 1 });
});
test("the user's own range wins; a missing side is open", () => {
  assert.deepEqual(yoeRange({ totalExperienceYears: 4, yoeRangeMin: 0, yoeRangeMax: 8 }), { min: 0, max: 8 });
  assert.deepEqual(yoeRange({ yoeRangeMin: 3 }), { min: 3, max: 60 });
});
test('no years and no range gives nothing', () => {
  assert.equal(yoeRange({}), null);
  assert.equal(yoeRange(null), null);
});
