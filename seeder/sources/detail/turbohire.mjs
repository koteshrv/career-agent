// Rule-driven: config/jd_rules/turbohire.json (what the site is, how it is fetched and read).
// This module only keeps the named exports tests and listing providers import.
import { ruleDetailer } from './_rules.mjs';

const d = ruleDetailer('turbohire');
export const { hosts } = d;
/** @returns {{site:string, id:string}|null} id is the canonical (re-encoded) token. */
export const parseTurbohireUrl = url => { const v = d.match({ url }); return v && { site: v.origin, id: v.id }; };
/** API payload -> {text, closed} | null. */
export const parseTurbohireJob = j => d.parse(j);
export default d;
