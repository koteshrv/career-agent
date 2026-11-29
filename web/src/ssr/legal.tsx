// Server entry for the static legal pages: scripts/build-content.mjs builds it with `vite build --ssr` and writes
// dist/<page>.html from render(), so crawlers that run no JavaScript (Google's OAuth review among them) get the full
// policy. Nothing here or in what it imports may touch window, document or localStorage at import time.
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { Privacy, Terms, Refund, Shipping, Contact } from '../pages/Legal';
import { About } from '../pages/About';
import { Methodology } from '../pages/Methodology';
import { routeConfig } from '../lib/routeMeta';

const PAGES = { '/privacy': Privacy, '/terms': Terms, '/refund': Refund, '/shipping': Shipping, '/contact': Contact, '/about': About, '/methodology': Methodology };

export const LEGAL_PATHS = Object.keys(PAGES) as (keyof typeof PAGES)[];

/** Title, description and body markup for one legal page. */
export function render(path: keyof typeof PAGES) {
  const Page = PAGES[path];
  const { title, description = '' } = routeConfig[path];
  return { title, description, body: renderToStaticMarkup(<MemoryRouter initialEntries={[path]}><Page /></MemoryRouter>) };
}
