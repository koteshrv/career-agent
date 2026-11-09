/** Pure helpers for evidence-confidence derivation. No external imports, so scripts/evidenceConfidence.test.ts runs in node. */

export type EvidenceConfidenceLevel = 'strong' | 'partial' | 'thin';

export interface EvidenceConfidence {
  level: EvidenceConfidenceLevel;
  label: string;
  detail: string;
  count?: number;
}

export interface EvaluationEvidenceInput {
  matches?: string[] | null;
  gaps?: string[] | null;
  reason?: string | null;
}

export interface EstimateEvidenceInput {
  skills_matched?: number | null;
  skills_total?: number;
  skills_have?: string[];
  skills_missing?: string[];
}

/**
 * Derives evidence confidence honestly from fields the API returns (matches, gaps, skills_matched, skills_have, reason).
 * Never invents numbers or statistics.
 */
export function getEvidenceConfidence(
  evaluation?: EvaluationEvidenceInput | null,
  estimate?: EstimateEvidenceInput | null
): EvidenceConfidence {
  // 1. Prioritize direct AI evaluation requirements/criteria matches
  if (Array.isArray(evaluation?.matches) && evaluation.matches.length > 0) {
    const count = evaluation.matches.length;
    if (count >= 3) {
      return {
        level: 'strong',
        label: 'Strong evidence',
        detail: `${count} matched requirements`,
        count,
      };
    }
    return {
      level: 'partial',
      label: 'Partial evidence',
      detail: `${count} matched requirement${count === 1 ? '' : 's'}`,
      count,
    };
  }

  // 2. Evaluation had 0 matches but identified specific gaps
  if (
    Array.isArray(evaluation?.matches) &&
    evaluation.matches.length === 0 &&
    Array.isArray(evaluation?.gaps) &&
    evaluation.gaps.length > 0
  ) {
    return {
      level: 'thin',
      label: 'Thin evidence',
      detail: `0 matched requirements (${evaluation.gaps.length} gap${evaluation.gaps.length === 1 ? '' : 's'})`,
      count: 0,
    };
  }

  // 3. Fallback to candidate estimate skills_matched count if provided
  if (typeof estimate?.skills_matched === 'number') {
    const count = estimate.skills_matched;
    const total = typeof estimate.skills_total === 'number' ? estimate.skills_total : null;
    if (count >= 3) {
      return {
        level: 'strong',
        label: 'Strong evidence',
        detail: total != null ? `${count} of ${total} skills matched` : `${count} matched skills`,
        count,
      };
    }
    if (count >= 1) {
      return {
        level: 'partial',
        label: 'Partial evidence',
        detail: total != null ? `${count} of ${total} skills matched` : `${count} matched skill${count === 1 ? '' : 's'}`,
        count,
      };
    }
    return {
      level: 'thin',
      label: 'Thin evidence',
      detail: total != null ? `0 of ${total} skills matched` : '0 matched skills',
      count: 0,
    };
  }

  // 4. Fallback to candidate estimate skills_have array
  if (Array.isArray(estimate?.skills_have) && estimate.skills_have.length > 0) {
    const count = estimate.skills_have.length;
    if (count >= 3) {
      return {
        level: 'strong',
        label: 'Strong evidence',
        detail: `${count} matched skills`,
        count,
      };
    }
    return {
      level: 'partial',
      label: 'Partial evidence',
      detail: `${count} matched skill${count === 1 ? '' : 's'}`,
      count,
    };
  }

  // 5. Fallback to evaluation summary reason without itemized requirements
  if (evaluation?.reason && evaluation.reason.trim().length > 0) {
    return {
      level: 'partial',
      label: 'Partial evidence',
      detail: 'Based on evaluation summary',
    };
  }

  // 6. Conservative fallback when no requirement/skill matches exist
  return {
    level: 'thin',
    label: 'Thin evidence',
    detail: 'Limited evidence data returned',
  };
}
