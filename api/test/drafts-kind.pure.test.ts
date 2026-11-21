import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as ai from '../src/saas/ai.js';

// The synced draft kinds (sync.ts draftSchema) must all be allowed by the table check (0027, widened by 0089).
describe('user_drafts kinds', () => {
  it('the latest kind check allows every kind the sync schema accepts', () => {
    const sync = readFileSync(new URL('../src/saas/sync.ts', import.meta.url), 'utf8');
    const kinds = sync.match(/kind: \{ type: 'string', enum: \[([^\]]+)\] \}/)?.[1].match(/'(\w+)'/g)?.map((k) => k.slice(1, -1)) ?? [];
    const mig = readFileSync(new URL('../migrations/0089_user_drafts_referral.sql', import.meta.url), 'utf8');
    for (const k of kinds) expect(mig).toContain(`'${k}'`);
    expect(kinds).toContain('referral');
  });
});

describe('prompts', () => {
  it('evaluate asks for equivalents and a fuller reason', () => {
    expect(ai.EVALUATE_RUBRIC).toMatch(/close equivalent/);
    expect(ai.EVALUATE_RUBRIC).toMatch(/minus 4 to 5/);
  });
  it('tailor asks for action verbs and a summary under 80 words', () => {
    const p = ai.tailorPrompt({ job: {}, outline: { groups: [], skills: [] } as never });
    expect(p).toMatch(/start every rewritten bullet with a strong past-tense action verb/);
    expect(p).toMatch(/summary is under 80 words/);
  });
});
