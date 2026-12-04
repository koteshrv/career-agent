import { applyDeterministicLatexFixes, compileLatex, LatexError, latexProblem, latexToText, RenderUnavailable } from './latex';

const LATEX_ERROR_RE =
  /\b(?:did not compile|won'?t compile|doesn'?t compile|does not compile|failed to compile|can'?t compile|cannot compile|compile error|compilation error|latex error|tex error|preview error|syntax error|undefined control sequence|missing (?:\$|\\end|item|inserted)|extra \}|runaway argument|emergency stop|paragraph ended before)\b/i;

const LATEX_FIX_RE =
  /\b(?:fix|repair|resolve|debug|correct)\b[\s\S]{0,60}\b(?:latex|tex|compile|compilation|preview|error|bug|issue|macro|command|escaping|braces?)\b|\b(?:latex|tex|compile|compilation|preview)\b[\s\S]{0,40}\b(?:broken|failing|failed|error|issue|bug|crash)\b|\b(?:error|issue|broken|failing|failed)\b[\s\S]{0,40}\b(?:preview|compile|latex|tex)\b/i;

const TEX_CMD_FIX_RE = /(?:\\item[A-Za-z]+|\(line \d+[:)])/i;

/** Whether a resume-chat message is asking to fix a LaTeX / compile / preview error rather than change wording. */
export function isLatexFixRequest(message: string): boolean {
  const m = message.trim();
  if (!m) return false;
  return LATEX_ERROR_RE.test(m) || LATEX_FIX_RE.test(m) || TEX_CMD_FIX_RE.test(m);
}

/** Pulls the likely TeX error line/message out of a user chat prompt when provided. */
export function extractErrorHint(message: string): string {
  const line = message.split(/\r?\n/).find((l) => LATEX_ERROR_RE.test(l) || TEX_CMD_FIX_RE.test(l));
  return (line ?? message).trim().slice(0, 300);
}

export type CompileAttempt =
  | { ok: true }
  | { ok: false; error: string; unavailable?: boolean };

export async function tryCompileTex(tex: string): Promise<CompileAttempt> {
  try {
    await compileLatex(tex);
    return { ok: true };
  } catch (err) {
    if (err instanceof LatexError) return { ok: false, error: err.message };
    if (err instanceof RenderUnavailable) return { ok: false, error: err.message, unavailable: true };
    return { ok: false, error: (err as Error)?.message ?? 'The LaTeX worker is unavailable', unavailable: true };
  }
}

export interface TexLineFix {
  start_line?: number;
  end_line?: number;
  find?: string;
  replace: string;
}

/** Applies 1-indexed line-range (or exact-substring) replacements safely without touching other lines. */
export function applyTexLineFixes(tex: string, fixes: unknown): string {
  if (!Array.isArray(fixes) || fixes.length === 0) return tex;
  const lines = tex.split('\n');
  const lineEdits: Array<{ start: number; end: number; replaceLines: string[] }> = [];
  const findEdits: Array<{ find: string; replace: string }> = [];

  for (const raw of fixes.slice(0, 12)) {
    if (!raw || typeof raw !== 'object') continue;
    const f = raw as Record<string, unknown>;
    if (typeof f.replace !== 'string') continue;
    if (typeof f.start_line === 'number' && Number.isInteger(f.start_line)) {
      const start = f.start_line;
      const end = typeof f.end_line === 'number' && Number.isInteger(f.end_line) ? f.end_line : start;
      if (start < 1 || end < start || end > lines.length) continue;
      lineEdits.push({ start, end, replaceLines: f.replace.split('\n') });
    } else if (typeof f.find === 'string' && f.find.length > 0 && f.find.length <= 2000) {
      findEdits.push({ find: f.find, replace: f.replace });
    }
  }

  // Apply line-range edits from bottom to top, ignoring overlapping ranges.
  lineEdits.sort((a, b) => b.start - a.start || b.end - a.end);
  let lastAppliedStart = Number.POSITIVE_INFINITY;
  for (const e of lineEdits) {
    if (e.end >= lastAppliedStart) continue;
    lines.splice(e.start - 1, e.end - e.start + 1, ...e.replaceLines);
    lastAppliedStart = e.start;
  }

  let out = lines.join('\n');
  for (const e of findEdits) {
    const idx = out.indexOf(e.find);
    if (idx >= 0) out = out.slice(0, idx) + e.replace + out.slice(idx + e.find.length);
  }
  return out;
}

function parseRepairJson(text: string): any {
  try {
    return JSON.parse(text);
  } catch { /* fall through */ }
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)(?:```|$)/i);
  const t = (fenced ? fenced[1] : text).trim();
  try {
    return JSON.parse(t);
  } catch { /* fall through */ }
  const from = t.indexOf('{');
  const to = t.lastIndexOf('}');
  if (from >= 0 && to > from) {
    try { return JSON.parse(t.slice(from, to + 1)); } catch { /* ignore */ }
  }
  return null;
}

function cleanReply(v: unknown): string {
  if (typeof v !== 'string') return '';
  return v.replace(/\s+/g, ' ').trim().slice(0, 400);
}

function repairPrompt(tex: string, errorText: string): string {
  const numbered = tex.split('\n').map((l, i) => `${i + 1}: ${l}`).join('\n');
  return `You are fixing a LaTeX compile error in a candidate's resume.
Return surgical line edits ONLY so pdflatex compiles cleanly without changing resume facts, numbers, dates, employers, or wording (except spacing/escaping/command syntax).
Compile error:
${errorText}

Rules:
- Fix only the broken LaTeX syntax, unescaped special characters (%, &, $, #, _), glued commands like \\itemLanguages -> \\item Languages, missing braces, or broken commands/environments.
- NEVER use \\input, \\include, \\write18, \\includegraphics, \\csname, ^^, or extra packages.
- Preserve every resume bullet, section, and fact.
- Each fix replaces 1-indexed lines start_line..end_line (inclusive) with replace (the fixed line text, without the line number prefix).
- Return JSON only: {"reply":"one short plain sentence naming what you fixed","fixes":[{"start_line":1,"end_line":1,"replace":"..."}]}.

Numbered LaTeX source:
${numbered}`;
}

export interface EnsureTexOpts {
  callModel?: (prompt: string, maxTokens: number) => Promise<string | null>;
  errorHint?: string;
  forceAiWhenUnavailable?: boolean;
  onFixing?: () => void;
  log?: { warn: (obj: object, msg: string) => void };
}

export interface EnsureTexResult {
  tex: string;
  fixed: boolean;
  compiled: boolean;
  unavailable: boolean;
  reply?: string;
  error?: string;
}

/**
 * Verifies a .tex document compiles and automatically repairs syntax/escaping errors (deterministic first, then up to
 * 2 surgical AI passes) without altering resume content. Gracefully skips when the LaTeX worker is unavailable unless
 * forceAiWhenUnavailable is set (e.g. an explicit user fix request).
 */
export async function ensureCompilableTex(tex: string, opts: EnsureTexOpts = {}): Promise<EnsureTexResult> {
  const initial = await tryCompileTex(tex);
  if (initial.ok) return { tex, fixed: false, compiled: true, unavailable: false };

  if (initial.unavailable && !opts.forceAiWhenUnavailable) {
    return { tex, fixed: false, compiled: false, unavailable: true, error: initial.error };
  }

  opts.onFixing?.();
  const origTextLen = latexToText(tex).length;
  let current = tex;
  let currentError = (!initial.unavailable && initial.error) || opts.errorHint || 'The LaTeX did not compile.';

  // Pass 0: deterministic fixes (e.g. \itemLanguages -> \item Languages).
  const det = applyDeterministicLatexFixes(current, currentError);
  if (det !== current && latexProblem(det) === null) {
    if (initial.unavailable) {
      return {
        tex: det,
        fixed: true,
        compiled: false,
        unavailable: true,
        reply: 'Fixed the LaTeX command spacing error.',
      };
    }
    const detCompile = await tryCompileTex(det);
    if (detCompile.ok) {
      return {
        tex: det,
        fixed: true,
        compiled: true,
        unavailable: false,
        reply: 'Fixed the LaTeX formatting error so it compiles cleanly.',
      };
    }
    if (!detCompile.unavailable) {
      current = det;
      currentError = detCompile.error;
    }
  }

  // Passes 1..2: surgical AI line repair.
  if (opts.callModel) {
    for (let pass = 0; pass < 2; pass++) {
      let raw: string | null = null;
      try {
        raw = await opts.callModel(repairPrompt(current, currentError), 1600);
      } catch (err) {
        opts.log?.warn({ err: (err as Error)?.message }, 'latex repair model call failed');
        break;
      }
      if (!raw) break;
      const plan = parseRepairJson(raw);
      if (!plan || typeof plan !== 'object') continue;
      const candidate = applyTexLineFixes(current, plan.fixes);
      if (candidate === current) continue;
      const problem = latexProblem(candidate);
      if (problem) {
        opts.log?.warn({ problem }, 'latex repair candidate rejected by latexProblem');
        continue;
      }
      const candTextLen = latexToText(candidate).length;
      if (origTextLen > 0 && (candTextLen < Math.floor(origTextLen * 0.7) || candTextLen > Math.ceil(origTextLen * 1.4 + 120))) {
        opts.log?.warn({ origTextLen, candTextLen }, 'latex repair candidate rejected due to content length drift');
        continue;
      }

      if (initial.unavailable) {
        return {
          tex: candidate,
          fixed: true,
          compiled: false,
          unavailable: true,
          reply: cleanReply(plan.reply) || 'Fixed the LaTeX formatting error.',
        };
      }

      const check = await tryCompileTex(candidate);
      if (check.ok) {
        return {
          tex: candidate,
          fixed: true,
          compiled: true,
          unavailable: false,
          reply: cleanReply(plan.reply) || 'Fixed the LaTeX formatting error so it compiles cleanly.',
        };
      }
      if (check.unavailable) {
        return {
          tex: candidate,
          fixed: true,
          compiled: false,
          unavailable: true,
          reply: cleanReply(plan.reply) || 'Applied the LaTeX fix.',
        };
      }
      current = candidate;
      currentError = check.error;
    }
  }

  return {
    tex: current,
    fixed: current !== tex,
    compiled: false,
    unavailable: Boolean(initial.unavailable),
    error: currentError,
  };
}
