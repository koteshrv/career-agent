import { ensureReadableStreamAsyncIterator, readPdfPageText } from './pdfjsCompat';

/**
 * Resume text, read in this browser: what POST /v1/ai/resume-import scores and POST /v1/resumes stores beside
 * the PDF. pdf.js is loaded on demand so it stays out of the main bundle.
 */
export async function readResumeText(file: File): Promise<string> {
  if (/\.docx$/i.test(file.name)) return (await import('./docxText')).docxText(await file.arrayBuffer());
  if (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) return (await file.text()).trim();
  ensureReadableStreamAsyncIterator();
  const [pdfjs, worker] = await Promise.all([import('pdfjs-dist/legacy/build/pdf.mjs'), import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const task = pdfjs.getDocument({ data: await file.arrayBuffer() });
  const doc = await task.promise;
  const pages: string[] = [];
  // ponytail: first 10 pages only — a resume that long is a CV, and the endpoint caps the text anyway.
  for (let i = 1; i <= Math.min(doc.numPages, 10); i++) {
    pages.push(await readPdfPageText(await doc.getPage(i)));
  }
  await task.destroy();
  return pages.join('\n\n').replace(/[ \t]+/g, ' ').trim();
}
