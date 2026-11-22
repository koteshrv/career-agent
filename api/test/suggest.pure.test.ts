import { describe, expect, it } from 'vitest';
import { pickSuggestions, suggestQuery } from '../src/suggest';

describe('suggestQuery', () => {
  it('trims, collapses and caps; too short or non-string is null', () => {
    expect(suggestQuery('  react   dev ')).toBe('react dev');
    expect(suggestQuery('a')).toBeNull();
    expect(suggestQuery(undefined)).toBeNull();
    expect(suggestQuery('x'.repeat(200))!.length).toBe(60);
    expect(suggestQuery(['data', 'x'])).toBe('data');
  });
});

describe('pickSuggestions', () => {
  const hits = [
    { title: 'Data Engineer', company: 'Datadog (careers)' },
    { title: 'data engineer', company: 'Acme' },
    { title: 'Senior Data Engineer', company: 'Acme' },
    { title: 'Backend Developer', company: 'Dataiku' }, // matched on company only
  ];
  it('dedupes, drops names that do not start with the typed words, titles before companies', () => {
    expect(pickSuggestions(hits, 'data')).toEqual([
      { type: 'title', text: 'Data Engineer' },
      { type: 'title', text: 'Senior Data Engineer' },
      { type: 'company', text: 'Datadog' },
      { type: 'company', text: 'Dataiku' },
    ]);
  });
  it('needs every word; caps counts; ignores junk', () => {
    expect(pickSuggestions(hits, 'data eng').map((s) => s.text)).toEqual(['Data Engineer', 'Senior Data Engineer']);
    const many = Array.from({ length: 20 }, (_, i) => ({ title: `Dev ${i}`, company: `Dev Co ${i}` }));
    const out = pickSuggestions(many, 'dev');
    expect(out.filter((s) => s.type === 'title')).toHaveLength(5);
    expect(out.filter((s) => s.type === 'company')).toHaveLength(3);
    expect(pickSuggestions(hits, 'backend data').map((s) => s.text)).toEqual([]);
    expect(pickSuggestions([{ title: 5, company: null }], 'dev')).toEqual([]);
  });
});
