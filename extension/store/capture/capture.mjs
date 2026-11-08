import { createRequire } from 'node:module';
const require = createRequire('~/.npm/_npx/9833c18b2d85bc59/node_modules/');
const { chromium } = require('playwright-core');
import fs from 'node:fs';
const OUT = process.argv[2], VIDEO = process.argv[3] === 'video';
fs.mkdirSync(OUT, { recursive: true });
const EXT = new URL('./ext', import.meta.url).pathname;
const day = (n) => new Date(Date.now() - n * 864e5).toISOString();
const app = (i, company, title, location, status, ago, fu, ats) => ({ id: 'a' + i, company, title, location, url: `https://boards.greenhouse.io/${company.toLowerCase().replace(/\W+/g, '')}/jobs/${1000 + i}`, status, appliedDate: day(ago), updatedAt: day(ago), atsProvider: ats, ...(fu ? { followUpDate: day(-fu) } : {}) });
const APPS = [
  app(1, 'Lumen Health', 'Frontend Engineer', 'Remote', 'INTERVIEWING', 6, 3, 'ashby'),
  app(2, 'Brightpath', 'Staff Software Engineer', 'Pune, India', 'APPLIED', 9, -1, 'lever'),
  app(3, 'Kestrel Payments', 'Senior React Developer', 'Bengaluru, India', 'APPLIED', 4, 3, 'greenhouse'),
  app(4, 'Fernbank', 'Full-Stack Engineer', 'Remote', 'SAVED', 1, 0, 'greenhouse'),
  app(5, 'Orbital Freight', 'Web Platform Engineer', 'Hyderabad, India', 'SAVED', 2, 0, 'lever'),
  app(6, 'Tidewater', 'Senior Frontend Engineer', 'Chennai, India', 'OFFER', 14, 0, 'ashby'),
];
const PROFILE = { firstName: 'Alex', lastName: 'Rivera', email: 'alex.rivera@example.com', phone: '+91 98765 43210', location: 'Bengaluru, Karnataka, India', linkedinUrl: 'https://linkedin.com/in/alexrivera', githubUrl: 'https://github.com/alexrivera', portfolioUrl: 'https://alexrivera.dev', workAuthorization: 'citizen', requiresSponsorship: false, workAuthByCountry: { IN: 'citizen' }, currentCtcLpa: '32', expectedCtcLpa: '42', noticeDays: '30', totalYoe: '6', currentCompany: 'Helix Systems', headline: 'Senior Frontend Engineer', skills: ['React', 'TypeScript', 'Design systems', 'Web performance', 'Node.js', 'CSS', 'Accessibility', 'Testing'], updatedAt: day(0) };
const ctx = await chromium.launchPersistentContext('/tmp/ca-rig-profile-' + Date.now(), {
  executablePath: '~/.cache/ms-playwright/chromium-1148/chrome-linux/chrome', headless: false,
  viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, ...(VIDEO ? { recordVideo: { dir: OUT + '/v', size: { width: 1280, height: 800 } } } : {}),
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--host-resolver-rules=MAP boards.greenhouse.io 127.0.0.1:8090', '--window-size=1280,900', '--no-first-run'],
});
let [sw] = ctx.serviceWorkers(); sw ??= await ctx.waitForEvent('serviceworker');
await sw.evaluate(([apps, profile, exp]) => chrome.storage.local.set({
  careeragent_connection: { mode: 'hosted', token: 'cae_demo_token', expiresAt: new Date(Date.now() + 6 * 864e5).toISOString(), email: 'alex.rivera@example.com' },
  careeragent_profile: profile, careeragent_applications: apps, careeragent_theme: 'light',
  careeragent_settings: { shareAnonymousStats: true, statsNoticeSeen: true, autoTrackOnAutofill: true, autoTrackOnSubmit: true, notificationsEnabled: true, followUpDays: 7, shareFieldReports: true },
}), [APPS, PROFILE]);
const page = await ctx.newPage();
await page.goto('http://boards.greenhouse.io/northwindlabs/jobs/4812937');
const panel = () => page.frames().find((f) => f.url().includes('sidepanel.html'));
await page.waitForTimeout(2500);
const cap = (t) => page.evaluate((t) => { let d = document.getElementById('cap'); if (!t) return d && d.remove(); if (!d) { d = document.createElement('div'); d.id = 'cap'; d.style.cssText = 'position:fixed;left:40px;bottom:34px;z-index:99;max-width:760px;background:#101828;color:#fff;font:600 21px/1.3 Inter,system-ui,sans-serif;padding:14px 20px;border-radius:12px;box-shadow:0 10px 30px rgba(0,0,0,.25)'; document.body.append(d); } d.textContent = t; }, t);
const shot = async (name, caption) => { await cap(caption || null); await page.waitForTimeout(250); await page.screenshot({ path: `${OUT}/${name}.png` }); };
const pscroll = (y) => panel().locator('main').evaluate((m, y) => m.scrollTo({ top: y, behavior: 'smooth' }), y);
const pause = (ms) => page.waitForTimeout(VIDEO ? ms : Math.min(ms, 600));
const pg = (y) => page.evaluate((y) => document.getElementById('pg').scrollTo({ top: y, behavior: 'smooth' }), y);

await shot('01-job', 'Reads the job posting right in the side panel');
await cap('Evaluate the fit against your profile before you spend time applying.'); await pause(1800);
await panel().getByRole('button', { name: /Evaluate with AI/ }).click();
await pause(1500);
await shot('02-scoring');
await panel().getByText('Good fit').waitFor({ timeout: 30000 });
await pause(2500);
await pscroll(190); await pause(900); await shot('03-score', 'See how well you fit before you apply');
await pause(3000);
await pg(900); await pause(1800);
await cap('Autofill reads the form, uses your profile, and drafts the open questions.'); await pg(0); await pause(2200);
await panel().getByRole('button', { name: /Autofill this application/ }).click();
await pause(1500); await shot('04-working');
await panel().getByText(/filled|Filled/).first().waitFor({ timeout: 60000 });
await pause(1500);
await pg(700); await pause(1500); await shot('05-filled-top', 'Fills the whole form, resume included');
await pg(1500); await pause(2800); await shot('06-filled-bottom', 'AI drafts the answers your profile cannot');
await panel().getByText('What was filled').click().catch(() => {}); await pause(2200); await shot('07-report', 'You review every field, then submit');
await cap('Applied jobs land in your pipeline automatically.'); await pause(1500);
await panel().getByRole('button', { name: 'Pipeline', exact: true }).click(); await pause(2500); await shot('08-pipeline', 'Every application tracked, with follow-up reminders'); await pause(3500);
await panel().getByRole('button', { name: 'Settings', exact: true }).click(); await pause(2200); await shot('09-settings', 'Your AI credits and privacy controls in one place'); await pause(3200);
await panel().locator('main').evaluate((m) => m.scrollTo({ top: 700, behavior: 'smooth' })); await pause(2500); await shot('10-settings-privacy', 'Anonymous data sharing is on by default and easy to turn off'); await pause(2500);
await cap(null);
await ctx.close();
console.log('done');
