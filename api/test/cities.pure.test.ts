import { describe, expect, it } from 'vitest';
import { cityIndex } from '../src/cities';

describe('cityIndex (pure)', () => {
  it('lists a city under the country most of its jobs name, merges spellings, drops regions', () => {
    const idx = cityIndex([
      { cc: 'GB', city: 'London', n: 1462 }, { cc: 'GB', city: 'Sydney', n: 51 }, { cc: 'AU', city: 'Sydney', n: 297 },
      { cc: 'GB', city: 'Albany', n: 50 }, { cc: 'US', city: 'Albany', n: 89 },
      { cc: 'IN', city: 'Bengaluru', n: 100 }, { cc: 'IN', city: 'Bangalore', n: 20 }, { cc: 'IN', city: 'Maharashtra', n: 500 },
    ]);
    expect(idx.get('GB')).toEqual([{ city: 'London', jobs: 1462 }]);
    expect(idx.get('AU')).toEqual([{ city: 'Sydney', jobs: 297 }]);
    expect(idx.get('US')).toEqual([{ city: 'Albany', jobs: 89 }]);
    expect(idx.get('IN')).toEqual([{ city: 'Bengaluru', jobs: 120 }]);
  });
});
