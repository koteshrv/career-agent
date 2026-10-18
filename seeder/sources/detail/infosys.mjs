// Rule-driven: config/jd_rules/infosys.json (what the site is, how it is fetched and read).
// This module only keeps the named exports tests and listing providers import.
import { ruleDetailer } from './_rules.mjs';

const d = ruleDetailer('infosys');
export const { hosts } = d;
/** getJobDesc JSON -> {text, final} | {text:'', closed}. */
export const parseInfosysJob = j => d.parse(j);
export default d;
