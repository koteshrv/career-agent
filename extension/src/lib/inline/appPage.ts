const RESUME = /resume|\bcv\b|curriculum/i;
/** A job application form: a resume/CV upload, or an email form on an apply page that mentions a resume. A chat box or search form is not. */
export function looksLikeApplicationPage(doc: Document): boolean {
  const upload = Array.from(doc.querySelectorAll<HTMLInputElement>('input[type="file"]')).some((f) =>
    RESUME.test([f.name, f.id, f.getAttribute('aria-label'), f.closest('label, fieldset, section, div')?.textContent?.slice(0, 200)].join(' ')));
  if (upload) return true;
  return Boolean(doc.querySelector('form input[type="email"]')) && /apply|application|careers?|jobs?/i.test(doc.title + doc.location?.pathname) && RESUME.test(doc.body?.innerText?.slice(0, 20000) ?? '');
}
