// Rule-driven: config/jd_rules/cars24.json (what the site is, how it is fetched and read).
// This module only keeps the named exports tests and listing providers import.
import { ruleDetailer } from './_rules.mjs';

const d = ruleDetailer('cars24');
export const { hosts } = d;

export default d;
