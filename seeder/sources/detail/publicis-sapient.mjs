// Rule-driven: config/jd_rules/publicis-sapient.json (what the site is, how it is fetched and read).
// This module only keeps the named exports tests and listing providers import.
import { ruleDetailer } from './_rules.mjs';

const d = ruleDetailer('publicis-sapient');
export const { hosts } = d;
/** Job page HTML -> {text} | null. */
export const parsePublicisJob = html => d.parse(html);
export default d;
