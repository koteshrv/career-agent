// SAP SuccessFactors Career Site Builder (careers.<co>.com/[<site>/]job/<slug>/<id>[-en_US]/):
// HCLTech, Wipro, Capgemini, Deloitte South Asia, EY, NTT DATA North America, SAP, ...
// CSB renders the posting server side and calls no JSON API for it, and these
// tenants carry no JobPosting JSON-LD, so the JD is read from the page's own
// markup: the "unify" layout's jobColumnOne (label/value blocks - Wipro keeps the
// real JD outside itemprop="description"), else the itemprop="description" spans.
import { fetchPage, innerHtmlAll, onPlatform, providerHosts } from './_platform.mjs';
import { htmlToTextFull, joinParts } from './_text.mjs';

// careers.capgemini.com is CSB too but listed under its own `capgemini` provider.
export const hosts = providerHosts('successfactors', ['careers.capgemini.com']);
const RE = /^https:\/\/[^/?#]+\/(?:[^/?#]+\/)?job\/[^/?#]+\/\d+(?:-[a-z]{2}_[A-Z]{2})?\/?(?:[?#]|$)/;
// The job page of a filled/removed posting still answers 200, with one of these instead of the job.
const CLOSED = /position has been filled|can(?:'|’)?t view this job|not available at this time|no longer (?:available|accepting)/i;

/** Pure: CSB job page HTML -> {text} | {text:'', closed} | null. Exported for tests. */
export function parseCsbPage(html, title = '') {
  const blocks = innerHtmlAll(html, /class="[^"]*\bjobColumnOne\b/);
  // Apply / "Start applying with LinkedIn" menus sit inside jobColumnOne.
  const noButtons = h => innerHtmlAll(h, /class="[^"]*\bunify-button-container\b/).reduce((s, b) => s.replace(b, ' '), h);
  const parts = (blocks.length ? blocks.slice(0, 1) : innerHtmlAll(html, /itemprop="description"/))
    .map(h => htmlToTextFull(noButtons(h)));
  const body = joinParts([...new Set(parts)]);
  if (blocks.length && body) return { text: body };  // the unify layout carries the title itself
  if (body) return { text: joinParts([htmlToTextFull(innerHtmlAll(html, /itemprop="title"/)[0]) || title, body]) };
  return CLOSED.test(htmlToTextFull(html)) ? { text: '', closed: true } : null;
}

export default {
  id: 'successfactors',
  hosts,
  matches: job => onPlatform(job, 'successfactors', hosts, RE),
  async fetch(job, ctx) {
    try {
      return parseCsbPage(await fetchPage(ctx, job.url), job.title);
    } catch (err) {
      if (err.status === 404 || err.status === 410) return { text: '', closed: true };
      throw err;
    }
  },
};
