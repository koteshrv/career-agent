// Rule-driven: config/jd_rules/eightfold.json (what the site is, how it is fetched and read).
// This module only keeps the named exports tests and listing providers import.
import { ruleDetailer } from './_rules.mjs';

const d = ruleDetailer('eightfold');
export const { hosts } = d;
/** position_details JSON -> {text, final} | {text:'', closed} | null. */
export const parsePositionDetails = j => d.parse(j);
export default d;
