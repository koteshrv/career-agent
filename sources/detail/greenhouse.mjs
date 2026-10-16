// Greenhouse: boards-api.greenhouse.io/v1/boards/<board>/jobs/<id>; `content` is HTML-escaped
// (htmlToTextFull's double decode handles it). Company-hosted pages (…?gh_jid=N) are handled
// when the board token is derivable: a `board=` query param, or the company's entry in providers.json.
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { fetchJsonWithRetry } from '../providers/_http.mjs';
import { htmlToTextFull, joinParts } from './_text.mjs';

// ponytail: company-hosted domains are a static list (the ones seen in the seeder DB); anything
// else with gh_jid is reached only via ats_provider === 'greenhouse'. Extend when a new one shows up.
export const hosts = [
  'greenhouse.io', 'databricks.com', 'stripe.com', 'careers.hellofresh.com', 'sumup.com', 'coreweave.com',
  'careers.airbnb.com', 'wayve.firststage.co', 'helsing.ai', 'n26.com', 'traderepublic.com', 'boomi.com',
  'druva.com', 'thoughtworks.com', 'scandit.com', 'stability.ai', 'highradius.com', 'observe.ai',
];
const GH_RE = /^https:\/\/(?:job-boards(?:\.eu)?|boards)\.greenhouse\.io\/([^/?#]+)\/jobs\/(\d+)/i;

let boardByCompany;
function companyBoard(company) {
  if (!boardByCompany) {
    boardByCompany = new Map();
    try {
      const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../providers.json');
      for (const e of JSON.parse(readFileSync(file, 'utf8'))) {
        const m = /greenhouse\.io\/(?:v1\/boards\/)?([^/?#]+)/.exec(`${e.api || ''} ${e.url || ''} ${e.careers_url || ''}`);
        if (m && e.company) boardByCompany.set(e.company.toLowerCase(), m[1]);
      }
    } catch { /* no providers.json: only URL-derivable boards work */ }
  }
  return boardByCompany.get((company || '').toLowerCase());
}

/** @returns {{board: string, id: string}|null} */
export function ghTarget(job) {
  const url = job.url || '';
  const m = GH_RE.exec(url);
  if (m) return { board: m[1], id: m[2] };
  let u;
  try { u = new URL(url); } catch { return null; }
  const jid = u.searchParams.get('gh_jid');
  if (!jid || !/^\d+$/.test(jid)) return null;
  const board = u.searchParams.get('board') || companyBoard(job.company);
  return board ? { board, id: jid } : null;
}

export function ghToText(d) {
  const pay = (d.pay_input_ranges || []).map(r => {
    const f = c => (c / 100).toLocaleString('en-US');
    return `${r.title || 'Pay range'} ${f(r.min_cents)} - ${f(r.max_cents)} ${r.currency_type || ''}`.trim();
  });
  return joinParts([d.title, htmlToTextFull(d.content), pay.length && pay.join('\n')]);
}

export default {
  id: 'greenhouse',
  hosts,
  matches: job => !!ghTarget(job),
  async fetch(job, ctx) {
    const { board, id } = ghTarget(job);
    try {
      const d = await fetchJsonWithRetry(ctx, `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(board)}/jobs/${id}?pay_transparency=true`, { timeoutMs: 15000 });
      const text = ghToText(d);
      return text ? { text } : null;
    } catch (err) {
      if (err.status === 404 || err.status === 410) return { text: '', closed: true };
      throw err;
    }
  },
};
