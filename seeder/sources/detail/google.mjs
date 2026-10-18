// Google Careers: config/jd_rules/google.json holds the URL shape, the RPC endpoint/id
// and how a job row becomes text (shared with providers/google.mjs). Plugin for the
// batchexecute envelope: an XSSI-prefixed array whose row[2] is the job as a JSON string.
import { BROWSER_LIKE_USER_AGENT, fetchTextWithRetry } from '../providers/_http.mjs';
import { compiledRule, pluginDetailer } from './_rules.mjs';
import { joinParts } from './_text.mjs';

const c = compiledRule('google');
const P = c.params;

/** @param {any[]} job - one job row of either RPC @returns {string} JD text without the title */
export const googleJobToText = job => (Array.isArray(job) ? c.body(job) : '');

/** Pure: batchexecute body -> {text, final} | {text:'', closed} | null. */
export function parseGoogleRpc(body, id) {
  const rows = JSON.parse(String(body).replace(/^\)\]\}'\s*/, ''));
  const row = rows.find(r => Array.isArray(r) && r[0] === P.rpc_row_tag && r[1] === P.rpc_id);
  if (!row) return null;
  if (row[2] == null) return Array.isArray(row[5]) && row[5][0] === P.not_found_status ? { text: '', closed: true } : null;
  const job = JSON.parse(row[2])?.[0];
  if (!Array.isArray(job) || String(job[P.id_index]) !== String(id)) return { text: '', closed: true };
  return { text: c.text(job), final: true };  // the page's own ds:0 record
}

export const { hosts } = c;
export default pluginDetailer('google', {
  parse: (body, { vars }) => parseGoogleRpc(body, vars.id),
  async fetch(job, ctx, { id }) {
    const fReq = JSON.stringify([[[P.rpc_id, JSON.stringify([id]), null, P.rpc_variant]]]);
    const body = await fetchTextWithRetry(ctx, P.rpc_url, {
      method: 'POST',
      headers: { 'user-agent': BROWSER_LIKE_USER_AGENT, accept: '*/*', 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: `f.req=${encodeURIComponent(fReq)}`,
      redirect: 'error', timeoutMs: P.timeout_ms,
    }, { retries: 1 });
    return parseGoogleRpc(body, id);
  },
});
