/** True for a resume that is still the template's sample text (My documents > Start from a template), so nothing real to score or write from. */
export const isSampleResume = (text?: string | null, filename?: string | null) =>
  /SAMPLE TEXT: replace every line/i.test(text ?? '') || /-template\.tex$/i.test(filename ?? '');
