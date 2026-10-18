// Rule-driven: config/jd_rules/bytedance.json (what the site is, how it is fetched and read).
// This module only keeps the named exports tests and listing providers import.
import { ruleDetailer } from './_rules.mjs';

const d = ruleDetailer('bytedance');
export const { hosts } = d;
/** API JSON -> {text, final} | {text:'', closed}; throws on an API error code. */
export const parseByteDanceJob = (json, id) => d.parse(json, { vars: { id } });
export default d;
