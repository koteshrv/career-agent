// Lever: api.lever.co/v0/postings/<site>/<id> carries description + lists[] (responsibilities /
// requirements) + additional; the board seeder previously kept only descriptionPlain.
import { fetchJsonWithRetry } from '../providers/_http.mjs';
import { htmlToTextFull, joinParts } from './_text.mjs';

const RE = /^https:\/\/jobs\.(eu\.)?lever\.co\/([^/?#]+)\/([0-9a-f-]{36})/i;
const parse = url => RE.exec(url || '');

export const hosts = ['jobs.lever.co', 'jobs.eu.lever.co'];

export function leverToText(d) {
  const html = s => htmlToTextFull(s);
  const lists = (d.lists || []).map(l => joinParts([html(l.text), html(l.content)]));
  return joinParts([
    html(d.description || d.descriptionBody) || d.descriptionPlain,
    ...lists,
    html(d.additional) || d.additionalPlain,
  ]);
}

export default {
  id: 'lever',
  hosts,
  matches: job => !!parse(job.url),
  async fetch(job, ctx) {
    const [, eu, site, id] = parse(job.url);
    try {
      const d = await fetchJsonWithRetry(ctx, `https://api.${eu ? 'eu.' : ''}lever.co/v0/postings/${site}/${id}`, { timeoutMs: 15000 });
      return { text: leverToText(d) };
    } catch (err) {
      if (err.status === 404 || err.status === 410) return { text: '', closed: true };
      throw err;
    }
  },
};
