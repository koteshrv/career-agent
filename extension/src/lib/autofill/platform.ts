/**
 * Which ATS platform a page belongs to, from its host and, for company-hosted careers sites, DOM markers. The slug names
 * the platform in field reports, so the owner sees autofill gaps per provider. 'custom' is a company's own form.
 */
const HOSTS: Array<[RegExp, string]> = [
  [/(^|\.)myworkdayjobs\.com$|(^|\.)myworkdaysite\.com$/, 'workday'],
  [/(^|\.)oraclecloud\.com$/, 'oracle'],
  [/(^|\.)successfactors\.(com|eu)$|(^|\.)sapsf\.(com|eu)$|(^|\.)jobs2web\.com$/, 'successfactors'],
  [/(^|\.)smartrecruiters\.com$/, 'smartrecruiters'],
  [/(^|\.)greenhouse\.io$/, 'greenhouse'],
  [/(^|\.)lever\.co$/, 'lever'],
  [/(^|\.)ashbyhq\.com$/, 'ashby'],
  [/(^|\.)icims\.com$/, 'icims'],
  [/(^|\.)taleo\.net$/, 'taleo'],
  [/(^|\.)peoplestrong\.com$/, 'peoplestrong'],
  [/(^|\.)paylocity\.com$/, 'paylocity'],
  [/(^|\.)workable\.com$/, 'workable'],
  [/(^|\.)ripplehire\.com$/, 'ripplehire'],
  [/(^|\.)applytojob\.com$|(^|\.)jazz\.co$/, 'jazzhr'],
  [/(^|\.)darwinbox\.(in|com)$/, 'darwinbox'],
  [/(^|\.)keka\.com$/, 'keka'],
  [/(^|\.)teamtailor\.com$/, 'teamtailor'],
  [/(^|\.)zohorecruit\.(com|in)$|(^|\.)zrecruit\.(com|in)$/, 'zohorecruit'],
  [/(^|\.)breezy\.hr$/, 'breezy'],
  [/(^|\.)recruitee\.com$/, 'recruitee'],
  [/(^|\.)freshteam\.com$/, 'freshteam'],
  [/(^|\.)jobvite\.com$/, 'jobvite'],
  [/(^|\.)pinpointhq\.com$/, 'pinpoint'],
  [/(^|\.)rippling\.com$/, 'rippling'],
  [/(^|\.)bamboohr\.com$/, 'bamboohr'],
  [/(^|\.)personio\.(de|com)$/, 'personio'],
  [/(^|\.)join\.com$/, 'join'],
  [/(^|\.)softgarden\.io$/, 'softgarden'],
  [/(^|\.)eightfold\.ai$/, 'eightfold'],
  [/(^|\.)avature\.net$/, 'avature'],
  [/(^|\.)csod\.com$/, 'csod'],
  [/(^|\.)zwayam\.com$/, 'zwayam'],
  [/(^|\.)ultipro\.com$/, 'ultipro'],
];

/** Markers for platforms that run on the company's own domain (Phenom, Workday, Oracle, SuccessFactors, iCIMS, Darwinbox). */
const DOM: Array<[string, string]> = [
  ['[data-automation-id]', 'workday'],
  ['oj-input-text, oj-select-single, [class*="oj-text-field"]', 'oracle'],
  ['.ph-apply-form, [data-ph-id], [class*="ph-page"]', 'phenom'],
  ['[class*="iCIMS_"], iframe[src*="icims.com"]', 'icims'],
  ['#resumator-application-form, [id^="resumator-"]', 'jazzhr'],
  ['[class*="db-field"], [class*="db-apply"]', 'darwinbox'],
  ['spl-input, spl-select, spl-dropzone', 'smartrecruiters'],
  ['[data-ui="application-form"]', 'workable'],
  ['form#applicationForm.form-horizontal, [class*="successfactors"]', 'successfactors'],
];

export function detectPlatform(url: string, doc: Document): string {
  try {
    const host = new URL(url).hostname.toLowerCase();
    for (const [re, slug] of HOSTS) if (re.test(host)) return slug;
  } catch {}
  for (const [sel, slug] of DOM) {
    try { if (doc.querySelector(sel)) return slug; } catch {}
  }
  return 'custom';
}
