// Rule-driven: config/jd_rules/successfactors.json (what the site is, how it is fetched and read).
// This module only keeps the named exports tests and listing providers import.
import { ruleDetailer } from './_rules.mjs';

const d = ruleDetailer('successfactors');
export const { hosts } = d;
/** Job page HTML -> {text} | {text:'', closed} | null. */
export const parseCsbPage = (html, title = '') => d.parse(html, { job: { title } });
export default d;
