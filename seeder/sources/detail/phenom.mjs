// Rule-driven: config/jd_rules/phenom.json (what the site is, how it is fetched and read).
// This module only keeps the named exports tests and listing providers import.
import { ruleDetailer } from './_rules.mjs';

const d = ruleDetailer('phenom');
export const { hosts } = d;
/** Job page HTML -> {text, final} | {text:'', closed} | null. */
export const parsePhenomPage = html => d.parse(html);
export default d;
