// Rule-driven: config/jd_rules/peoplestrong.json (what the site is, how it is fetched and read).
// This module only keeps the named exports tests and listing providers import.
import { ruleDetailer } from './_rules.mjs';

const d = ruleDetailer('peoplestrong');
export const { hosts } = d;
/** API JSON -> {text} | {text:'', closed} | null. */
export const parsePeopleStrongJob = j => d.parse(j);
export default d;
