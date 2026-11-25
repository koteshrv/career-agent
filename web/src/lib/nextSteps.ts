/** Which next-step prompts the For you list shows. Pure, so scripts/nextSteps.test.ts runs in node. */
export type NextStep = 'tailor' | 'telegram';

export const nextStepsKey = (userId: string) => `ca_next_steps:${userId}`;

export function readDismissed(userId: string): NextStep[] {
  try {
    const v = JSON.parse(localStorage.getItem(nextStepsKey(userId)) || '[]');
    return Array.isArray(v) ? v.filter((s): s is NextStep => s === 'tailor' || s === 'telegram') : [];
  } catch { return []; }
}

export function writeDismissed(userId: string, steps: NextStep[]) {
  try { localStorage.setItem(nextStepsKey(userId), JSON.stringify(steps)); } catch { /* private window: it may show again next visit */ }
}

export interface NextStepsInput {
  /** A stored ranked list is on screen (not still being prepared or ranked) with at least one row. */
  ready: boolean;
  /** The user already has a tailored resume draft. */
  hasTailored: boolean;
  /** Plan has instant alerts, the bot exists and Telegram is not linked yet. */
  canLinkTelegram: boolean;
  dismissed: NextStep[];
}

export function visibleNextSteps({ ready, hasTailored, canLinkTelegram, dismissed }: NextStepsInput): Record<NextStep, boolean> {
  return {
    tailor: ready && !hasTailored && !dismissed.includes('tailor'),
    telegram: ready && canLinkTelegram && !dismissed.includes('telegram'),
  };
}
