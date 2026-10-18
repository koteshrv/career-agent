// Rule-driven: config/jd_rules/epam.json (what the site is, how it is fetched and read).
// This module only keeps the named exports tests and listing providers import.
import { ruleDetailer } from './_rules.mjs';

const d = ruleDetailer('epam');
export const { hosts } = d;
/** Job page HTML -> {text, final} | {text:'', closed} | null. */
export const parseEpamPage = html => d.parse(html);
/** Search-API row or pageProps.job -> JD text without the title (providers/epam.mjs). */
export const epamToText = job => d.body(job);
export default d;
