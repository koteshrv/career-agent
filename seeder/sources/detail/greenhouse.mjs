// Greenhouse: fetch and text come from config/jd_rules/greenhouse.json. Plugin for the
// one thing a rule cannot say: a company-hosted page (…?gh_jid=N) names its board only
// in a `board=` query param or in the company's providers.json entry.
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { compiledRule, pluginDetailer } from './_rules.mjs';

const c = compiledRule('greenhouse');
const P = c.params;
const boardRe = new RegExp(P.board_in_provider_url);

let boardByCompany;
function companyBoard(company) {
  if (!boardByCompany) {
    boardByCompany = new Map();
    try {
      const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../providers.json');
      for (const e of JSON.parse(readFileSync(file, 'utf8'))) {
        const m = boardRe.exec(`${e.api || ''} ${e.url || ''} ${e.careers_url || ''}`);
        if (m && e.company) boardByCompany.set(e.company.toLowerCase(), m[1]);
      }
    } catch { /* no providers.json: only URL-derivable boards work */ }
  }
  return boardByCompany.get((company || '').toLowerCase());
}

/** @returns {{board: string, id: string}|null} */
export function ghTarget(job) {
  const v = c.match({ url: job.url });
  if (v) return { board: v.board, id: v.id };
  let u;
  try { u = new URL(job.url || ''); } catch { return null; }
  const jid = u.searchParams.get(P.job_id_param);
  if (!jid || !/^\d+$/.test(jid)) return null;
  const board = u.searchParams.get(P.board_param) || companyBoard(job.company);
  return board ? { board, id: jid } : null;
}

export const { hosts } = c;
export default pluginDetailer('greenhouse', { vars: ghTarget });
