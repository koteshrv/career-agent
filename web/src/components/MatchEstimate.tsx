import type { Candidate } from '../lib/saas/client';
import { matchLabel, matchLevel, skillsLine } from '../lib/matchEstimate';
import { cn } from '../lib/utils';

const TINT = { strong: 'bg-tint-green', fair: 'bg-tint-yellow', weak: 'bg-muted' } as const;

/** The no-AI "Match 72%" chip plus "5 of 12 skills". `labelled` says "Estimated match" where an AI score sits beside it. */
export function MatchEstimate({ c, labelled = false }: { c: Pick<Candidate, 'match' | 'skills_matched' | 'skills_total'>; labelled?: boolean }) {
  if (typeof c.match !== 'number') return null; // an API without the estimate yet
  const skills = skillsLine(c.skills_matched, c.skills_total);
  return (
    <>
      <span className={cn('inline-flex h-5 items-center rounded-full px-2 font-medium tabular-nums text-foreground', TINT[matchLevel(c.match)])}>{matchLabel(c.match, labelled)}</span>
      {skills && <span>{skills}</span>}
    </>
  );
}
