import { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { ensureReadableStreamAsyncIterator } from '../lib/pdfjsCompat';

type Doc = { numPages: number; getPage: (n: number) => Promise<any> };
/** A loaded PDF and the pdf.js task that owns it: destroying the task frees the document and its worker data. */
type Loaded = { doc: Doc; task: { destroy: () => Promise<void> } };
const drop = (l: Loaded | null) => { l?.task.destroy().catch(() => {}); };

/**
 * A PDF drawn as sheets of paper on the page's own surface, with pdf.js (already used to read uploaded resumes), instead
 * of the browser's PDF viewer: no viewer toolbar, the same look in light and dark, each page fitted to the column width
 * (up to a Letter page at about 100%) and redrawn sharp when the column resizes.
 */
export function PdfPages({ url, title }: { url: string; title: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [doc, setDoc] = useState<Doc | null>(null);
  const [width, setWidth] = useState(0);
  const [failed, setFailed] = useState(false);

  const current = useRef<Loaded | null>(null);
  useEffect(() => () => drop(current.current), []);
  useEffect(() => {
    let live = true;
    (async () => {
      ensureReadableStreamAsyncIterator();
      const [pdfjs, worker] = await Promise.all([import('pdfjs-dist/legacy/build/pdf.mjs'), import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')]);
      pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
      const task = pdfjs.getDocument({ url });
      const loaded: Loaded = { doc: (await task.promise) as unknown as Doc, task };
      if (!live) return drop(loaded);
      // The old pages stay up until the new PDF is ready, so an edit never makes the column jump; then the old one goes.
      const old = current.current;
      current.current = loaded;
      setDoc(loaded.doc);
      setFailed(false);
      if (old) setTimeout(() => drop(old), 1000);
    })().catch(() => live && setFailed(true));
    return () => { live = false; };
  }, [url]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.min(816, Math.floor(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  if (failed) {
    return (
      <div className="p-4">
        <iframe title={title} src={`${url}#view=FitH&toolbar=0&navpanes=0`} className="h-[80vh] w-full rounded-sm border-0" />
      </div>
    );
  }
  return (
    <div ref={box} className="mx-auto w-full max-w-[816px]">
      {!doc || !width ? (
        <p className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground" aria-live="polite"><Loader2 className="size-4 animate-spin" />Drawing the pages</p>
      ) : (
        <div className="space-y-5">
          {Array.from({ length: doc.numPages }, (_, i) => <Page key={`${url}:${i}`} doc={doc} n={i + 1} of={doc.numPages} width={width} title={title} />)}
        </div>
      )}
    </div>
  );
}

function Page({ doc, n, of, width, title }: { doc: Doc; n: number; of: number; width: number; title: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [ratio, setRatio] = useState(11 / 8.5);
  useEffect(() => {
    let live = true;
    let task: { cancel: () => void; promise: Promise<void> } | null = null;
    // Debounced, so dragging the window does not queue a redraw per pixel.
    const t = setTimeout(async () => {
      const page = await doc.getPage(n);
      if (!live || !canvas.current) return;
      const base = page.getViewport({ scale: 1 });
      setRatio(base.height / base.width);
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      const vp = page.getViewport({ scale: (width / base.width) * dpr });
      const c = canvas.current;
      c.width = Math.floor(vp.width);
      c.height = Math.floor(vp.height);
      task = page.render({ canvas: c, canvasContext: c.getContext('2d')!, viewport: vp });
      await task!.promise.catch(() => {});
    }, 80);
    return () => { live = false; clearTimeout(t); task?.cancel(); };
  }, [doc, n, width]);
  return (
    <figure className="m-0">
      <canvas
        ref={canvas}
        role="img"
        aria-label={`${title}, page ${n} of ${of}`}
        style={{ width, height: Math.round(width * ratio) }}
        className="block bg-white shadow-[0_1px_2px_rgb(0_0_0/0.08),0_8px_24px_-8px_rgb(0_0_0/0.18)] ring-1 ring-black/5"
      />
      {of > 1 && <figcaption className="mt-1.5 text-center text-xs text-muted-foreground">Page {n} of {of}</figcaption>}
    </figure>
  );
}
