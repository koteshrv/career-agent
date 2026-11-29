// Rule-driven: config/jd_rules/spire2grow.json (what the site is, how it is fetched and read).
// This module only keeps the named exports tests and listing providers import.
import { ruleDetailer } from './_rules.mjs';

const d = ruleDetailer('spire2grow');
export const { hosts } = d;
/** @returns {{host:string, id:string}|null} */
export const parseSpireUrl = url => { const v = d.match({ url, ats_provider: 'spire2grow' }); return v && { host: v.hostname, id: v.id }; };
/** Requisition payload -> {text, closed} | null. */
export const parseSpireJob = j => d.parse(j);
export default d;
