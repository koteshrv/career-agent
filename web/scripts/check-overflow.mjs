// Walks the main routes at 360, 390, 1024 and 1440px, signed out and signed in, and fails on horizontal overflow:
// the page scrolling sideways, or a vertical scroller (feed, reading pane, page body) that also scrolls sideways.
//
//   PLAYWRIGHT=/path/to/node_modules/playwright node scripts/check-overflow.mjs
//
// CHROMIUM=/path/to/chrome overrides the browser binary. Playwright is not a dependency of this repo; point PLAYWRIGHT at any install of it (or have it resolvable as
// `playwright`), with its Chromium downloaded (`npx playwright install chromium`). The script starts
// `vite` with the in-browser account mock (VITE_SAAS_MOCK=1) on port 5299 and stops it at the end; set BASE_URL to
// check a server you already run instead. The job index is answered from fixtures with a long company name, title
// and URL, so no network or bot check is needed.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const pw = await import(process.env.PLAYWRIGHT || 'playwright');
const chromium = pw.chromium ?? pw.default.chromium;
const PORT = 5299;
let base = process.env.BASE_URL;
let server;
if (!base) {
  base = `http://localhost:${PORT}`;
  const root = fileURLToPath(new URL('..', import.meta.url));
  server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(PORT), '--strictPort'], { cwd: root, env: { ...process.env, VITE_SAAS_MOCK: '1' }, stdio: 'ignore' });
  for (let i = 0; ; i++) {
    if (await fetch(base).then((r) => r.ok, () => false)) break;
    if (i > 60) throw new Error('vite did not start');
    await new Promise((r) => setTimeout(r, 500));
  }
}

const LONG = 'Supercalifragilistic-Technologies-International-Private-Limited-GlobalCapabilityCentre';
const URL_LONG = `https://careers.example.com/jobs/${'x'.repeat(200)}`;
const now = new Date().toISOString();
const jobs = Array.from({ length: 30 }, (_, i) => ({
  id: `job${i}`,
  company: i === 1 ? LONG : `Company ${i}`,
  title: i === 2 ? 'Senior_Principal_Staff_Software_Engineer_Platform_Infrastructure_Reliability' : `Software Engineer ${i}`,
  location: 'Bengaluru, India',
  url: URL_LONG,
  country_code: 'IN',
  description: `<p>${'Lorem ipsum dolor sit amet. '.repeat(40)}</p><p>${URL_LONG}</p><pre>${'const x = 1; '.repeat(40)}</pre>`,
  created_at: now,
}));
const apps = Array.from({ length: 10 }, (_, i) => ({
  id: `app${i}`, company: i === 0 ? LONG : `Company ${i}`, title: i === 1 ? jobs[2].title : `Engineer ${i}`, url: URL_LONG,
  status: ['SAVED', 'APPLIED', 'INTERVIEWING', 'OFFER', 'ARCHIVED'][i % 5], appliedDate: now, followUpDate: now, updatedAt: now,
}));
const account = {
  user: { id: 'usr_check', email: `${'long'.repeat(12)}@example.com`, name: 'Check', avatarUrl: null, emailVerified: true, createdAt: now },
  subscription: { plan: 'pro', status: 'active', interval: 'month', currency: 'INR', currentPeriodEnd: now, cancelAtPeriodEnd: false, provider: 'razorpay' },
  usage: { creditsIncluded: 100, creditsUsed: 0, resetsAt: null },
  entitlements: ['ai_evaluate', 'ai_drafts', 'ai_resume_import'],
};

const ROUTES = {
  out: ['/', '/jobs', '/jobs/job1', '/pricing', '/about', '/privacy', '/companies', '/signin', `/share?text=${encodeURIComponent(`Check out this job at ${LONG}: ${jobs[2].title} ${URL_LONG}`)}`],
  in: ['/jobs', '/jobs/job1', '/matches', '/pipeline', '/pipeline/followups', '/pipeline/stats', '/drafts', '/profile', '/settings', '/account', '/account/billing'],
};

const probe = () => {
  const name = (el) => `${el.tagName.toLowerCase()}.${String(el.className).trim().split(/\s+/).slice(0, 5).join('.')}`;
  const de = document.documentElement;
  const found = [];
  if (de.scrollWidth > de.clientWidth) {
    const wide = [...document.querySelectorAll('body *')].filter((el) => el.getBoundingClientRect().right > de.clientWidth + 1);
    found.push(`page is ${de.scrollWidth}px wide in ${de.clientWidth}px; e.g. ${wide.slice(-3).map(name).join(', ')}`);
  }
  // Deliberate sideways scrollers say so with overflow-x-auto / overflow-auto; anything else is a vertical scroller leaking sideways.
  for (const el of document.querySelectorAll('body *')) {
    const s = getComputedStyle(el);
    if (s.overflowX === 'auto' && el.scrollWidth > el.clientWidth + 1 && !/\boverflow-(x-)?auto\b/.test(String(el.className))) {
      found.push(`${name(el)} scrolls sideways (${el.scrollWidth}px in ${el.clientWidth}px)`);
    }
  }
  return found;
};

const failures = [];
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
try {
  for (const who of ['out', 'in']) {
    for (const width of [360, 390, 1024, 1440]) {
      const ctx = await browser.newContext({ viewport: { width, height: width < 768 ? 844 : 800 }, isMobile: width < 768, hasTouch: width < 768 });
      await ctx.route(/\/v1\/(jobs|countries|companies)(\/|\?|$)/, (route) => {
        const u = new URL(route.request().url());
        const body =
          u.pathname === '/v1/countries' ? { success: true, countries: [{ code: 'IN', name: 'India', count: 30 }] }
          : u.pathname === '/v1/companies' ? { success: true, totals: { companies: 2, active_jobs: 30 }, companies: [{ name: LONG, job_count: 3 }, { name: 'Company 2', job_count: 1 }], total: 2, limit: 50, offset: 0, has_more: false }
          : u.pathname === '/v1/jobs/default' ? { success: true, jobs, limit: 100, offset: 0, has_more: false }
          : u.pathname.startsWith('/v1/jobs/') ? { success: true, job: jobs.find((j) => u.pathname.endsWith(`/${j.id}`)) ?? jobs[0] }
          : { success: true, jobs, limit: 50, offset: 0, has_more: false };
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
      });
      await ctx.addInitScript(([signedIn, account, apps]) => {
        sessionStorage.setItem('careeragent_session_jwt', 'check');
        localStorage.setItem('careeragent-saas-mock', JSON.stringify({ account: signedIn ? account : null, signedIn, invoices: [], pending: null }));
        localStorage.setItem('careeragent_tracked_applications', JSON.stringify(apps));
      }, [who === 'in', account, apps]);
      const page = await ctx.newPage();
      for (const path of ROUTES[who]) {
        await page.goto(base + path, { waitUntil: 'load' });
        await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
        await page.waitForTimeout(300);
        for (const f of await page.evaluate(probe)) failures.push(`${who === 'in' ? 'signed in ' : ''}${path} @${width}px: ${f}`);
      }
      await ctx.close();
    }
  }
} finally {
  await browser.close();
  server?.kill();
}

if (failures.length) {
  console.error(`Horizontal overflow on ${failures.length} route/viewport(s):\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log(`No horizontal overflow on ${ROUTES.out.length + ROUTES.in.length} routes at 360, 390, 1024 and 1440px.`);
