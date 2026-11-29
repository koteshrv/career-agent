// Rule-driven: config/jd_rules/zwayam.json (what the site is, how it is fetched and read).
// This module only keeps the named exports tests and listing providers import.
import { ruleDetailer } from './_rules.mjs';

const d = ruleDetailer('zwayam');
export const { hosts } = d;
/** API JSON -> {text, closed} | null. */
export const parseZwayamJob = j => d.parse(j);
export default d;
