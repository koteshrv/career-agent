// Rule-driven: config/jd_rules/ripplehire.json (what the site is, how it is fetched and read).
// This module only keeps the named exports tests and listing providers import.
import { ruleDetailer } from './_rules.mjs';

const d = ruleDetailer('ripplehire');
export const { hosts } = d;
/** candidatejobdetail JSON -> {text, final} | {text:'', closed}. */
export const parseRippleHireJob = (j, id) => d.parse(j, { vars: { id } });
export default d;
