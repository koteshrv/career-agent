/** Text for the no-AI match estimate on For you rows. Level is for a subtle tint only; the words always carry the meaning. */
export function matchLabel(match: number, estimated = false): string {
  return `${estimated ? 'Estimated match' : 'Match'} ${Math.round(Math.min(100, Math.max(0, match)))}%`;
}

export function matchLevel(match: number): 'strong' | 'fair' | 'weak' {
  return match >= 70 ? 'strong' : match >= 50 ? 'fair' : 'weak';
}

/** "5 of 12 skills", or null when the profile has no skills to count. */
export function skillsLine(matched: number | null, total: number): string | null {
  return total > 0 && matched !== null ? `${matched} of ${total} skills` : null;
}
