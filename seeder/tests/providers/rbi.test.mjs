import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import rbi, { parseRbiVacancies, isCaptchaPage, startXvfb, pickDisplayNumber, findOnPath, launchChrome, loadRbiPage } from '../../sources/providers/rbi.mjs';

const LISTING = readFileSync(new URL('../fixtures/rbi-vacancies.html', import.meta.url), 'utf8');
const CAPTCHA = readFileSync(new URL('../fixtures/rbi-captcha.html', import.meta.url), 'utf8');
const NOW = Date.UTC(2026, 10, 18, 6);
const DAY = 86_400_000;

// Injected page loader: the live browser is never started in tests.
const page = (state, html) => ({ loadPage: async () => ({ state, html }) });

test('rbi: id and detect', () => {
  assert.equal(rbi.id, 'rbi');
  assert.ok(rbi.detect({ provider: 'rbi' })?.url);
  assert.ok(rbi.detect({ careers_url: 'https://opportunities.rbi.org.in/scripts/vacancies.aspx' })?.url);
  assert.equal(rbi.detect({ careers_url: 'https://opportunities.rbi.org.in/scripts/bs_viewcontent.aspx?Id=5199' }), null);
  assert.equal(rbi.detect({ careers_url: 'https://rbi.org.in/' }), null);
  assert.equal(rbi.detect(null), null);
});

test('rbi: parses the 17 listed notices, one per Id, with the date from the row above', () => {
  const notices = parseRbiVacancies(LISTING);
  assert.equal(notices.length, 17);
  assert.equal(new Set(notices.map((n) => n.url)).size, 17, 'one entry per vacancy');

  const first = notices[0];
  assert.equal(first.url, 'https://opportunities.rbi.org.in/scripts/bs_viewcontent.aspx?Id=5199');
  assert.match(first.title, /^Engagement of Part-Time Medical Consultants \(MC\)/);
  assert.equal(first.postedAt, Date.UTC(2026, 10, 2), 'Nov 02, 2026 header');

  // Row without its own date header (Id 5172) inherits the header above it (Sep 16, 2026).
  const srinagar = notices.find((n) => n.url.endsWith('Id=5172'));
  assert.equal(srinagar.postedAt, Date.UTC(2026, 8, 16));

  for (const n of notices) assert.ok(n.url.startsWith('https://opportunities.rbi.org.in/scripts/bs_viewcontent.aspx?Id='), n.url);
});

test('rbi: decodes entities and curly quotes in titles', () => {
  const titles = parseRbiVacancies(LISTING).map((n) => n.title);
  assert.ok(titles.some((t) => t.includes('Bank’s Medical Consultant')));
  assert.ok(titles.some((t) => t.includes('Terms & Conditions')), 'the &amp; entity is decoded');
  assert.ok(titles.every((t) => !/&amp;|&#/.test(t)));
});

test('rbi: parse handles empty and malformed input', () => {
  assert.deepEqual(parseRbiVacancies(''), []);
  assert.deepEqual(parseRbiVacancies(null), []);
  assert.deepEqual(parseRbiVacancies('<div>no table</div>'), []);
  assert.deepEqual(parseRbiVacancies('<table class="tablebg"><tr><td class="link2"><a href="https://evil.example/scripts/bs_viewcontent.aspx?Id=1">x</a></td></tr></table>'), []);
});

test('rbi: fetch returns the open vacancies as registration-shaped jobs', async () => {
  const jobs = await rbi.fetch({ now: NOW }, page('listing', LISTING));
  assert.equal(jobs.length, 17, 'all 17 listed notices are open on 18 Nov 2026');
  for (const j of jobs) {
    assert.equal(j.country_code, 'IN');
    assert.equal(j.company, 'Reserve Bank of India');
    assert.match(j.url, /^https:\/\/opportunities\.rbi\.org\.in\/scripts\/bs_viewcontent\.aspx\?Id=\d+$/);
    assert.ok(j.description.includes(`Official Notice: ${j.url}`));
    assert.doesNotMatch(j.url, /login|apply/i);
    assert.equal(j.closingAt, undefined, 'the listing carries no closing date');
  }
});

test('rbi: locations come from the title (known city, else the last short segment)', async () => {
  const jobs = await rbi.fetch({ now: NOW }, page('listing', LISTING));
  const byId = (id) => jobs.find((j) => j.url.endsWith(`Id=${id}`));
  assert.equal(byId(5199).location, 'New Delhi');
  assert.equal(byId(5194).location, 'Itanagar');
  assert.equal(byId(5149).location, 'Goa', 'Panaji, Goa -> Goa');
  assert.equal(byId(5173).location, 'Jammu');
});

test('rbi: expiry uses isGovOpen (no closing date: open for 6 months after posting)', async () => {
  // Oldest notice (Aug 21, 2026) is open until Feb 17, 2027, and gone after that.
  const oldest = (await rbi.fetch({ now: Date.UTC(2027, 1, 16) }, page('listing', LISTING))).find((j) => j.url.endsWith('Id=5146'));
  assert.ok(oldest, 'still open just before the 6-month window closes');
  const later = await rbi.fetch({ now: Date.UTC(2027, 1, 18) }, page('listing', LISTING));
  assert.ok(!later.some((j) => j.url.endsWith('Id=5146')), 'Aug 21 notice dropped after its window');
  assert.ok(later.some((j) => j.url.endsWith('Id=5199')), 'Nov 2 notice still open (window to May 1, 2027)');
  assert.ok(later.length < 17);
});

test('rbi: a CAPTCHA page returns zero jobs and does not throw', async () => {
  assert.equal(isCaptchaPage(CAPTCHA), true);
  assert.equal(isCaptchaPage(LISTING), false);
  const jobs = await rbi.fetch({ now: NOW }, page('captcha', CAPTCHA));
  assert.deepEqual(jobs, []);
});

test('rbi: a timeout with neither table nor CAPTCHA throws, instead of returning an empty board', async () => {
  await assert.rejects(rbi.fetch({ now: NOW }, page('timeout', '<html>challenge</html>')), /did not render/);
});

test('rbi: a rendered page with no vacancy rows throws (shape changed)', async () => {
  await assert.rejects(rbi.fetch({ now: NOW }, page('listing', '<table class="tablebg"></table>')), /no vacancy rows/);
});

// ---- display, launch and cleanup (mocks only; no Xvfb or Chrome is started) ----

const noSocket = () => false;

function fakeBrowser({ html = LISTING, gotoErr = null, probe = { rows: 17, captcha: false } } = {}) {
  const calls = { closed: 0, opts: null, stopped: 0 };
  const pg = {
    goto: async () => { if (gotoErr) throw gotoErr; },
    evaluate: async () => probe,
    content: async () => html,
    waitForTimeout: async () => {},
  };
  const browser = { newContext: async () => ({ newPage: async () => pg }), close: async () => { calls.closed++; } };
  const launch = async (opts) => { calls.opts = opts; return browser; };
  const xvfb = { display: ':99', stop: () => { calls.stopped++; } };
  return { calls, launch, xvfb };
}

async function withDisplay(value, fn) {
  const saved = process.env.DISPLAY;
  if (value === undefined) delete process.env.DISPLAY; else process.env.DISPLAY = value;
  try { return await fn(); } finally {
    if (saved === undefined) delete process.env.DISPLAY; else process.env.DISPLAY = saved;
  }
}

test('rbi: pickDisplayNumber skips taken displays', () => {
  const taken = new Set(['/tmp/.X99-lock', '/tmp/.X11-unix/X100']);
  assert.equal(pickDisplayNumber({ exists: (p) => taken.has(p) }), 101);
  assert.throws(() => pickDisplayNumber({ exists: () => true, from: 99, to: 100 }), /no free X display/);
});

test('rbi: findOnPath searches PATH entries in order', () => {
  const env = { PATH: '/a:/b' };
  assert.equal(findOnPath('Xvfb', { env, exists: (p) => p === '/b/Xvfb' }), '/b/Xvfb');
  assert.equal(findOnPath('Xvfb', { env, exists: () => false }), null);
});

test('rbi: startXvfb returns null without spawning when the binary is missing', async () => {
  let spawned = 0;
  const r = await startXvfb({ findBin: () => null, spawnFn: () => { spawned++; } });
  assert.equal(r, null);
  assert.equal(spawned, 0);
});

test('rbi: startXvfb spawns on the given display, waits for its socket, and stop() kills it', async () => {
  const seen = { args: null, killed: 0 };
  let checks = 0;
  const proc = { on() {}, kill: () => { seen.killed++; } };
  const r = await startXvfb({
    findBin: () => '/usr/bin/Xvfb',
    spawnFn: (bin, args) => { seen.args = [bin, args]; return proc; },
    exists: (p) => p === '/tmp/.X11-unix/X99' && ++checks > 1,
    num: 99,
    pollMs: 1,
  });
  assert.equal(r.display, ':99');
  assert.deepEqual(seen.args, ['Xvfb', [':99', '-screen', '0', '1366x900x24']]);
  r.stop();
  assert.equal(seen.killed, 1);
});

test('rbi: startXvfb throws and kills the process if it exits before the socket appears', async () => {
  const seen = { killed: 0 };
  const proc = { on(ev, cb) { if (ev === 'exit') setImmediate(cb); }, kill: () => { seen.killed++; } };
  await assert.rejects(
    startXvfb({ findBin: () => '/usr/bin/Xvfb', spawnFn: () => proc, exists: noSocket, num: 99, pollMs: 1 }),
    /did not start/,
  );
  assert.equal(seen.killed, 1);
});

test('rbi: launchChrome tries bundled, then channel chrome, then /usr/bin/google-chrome', async () => {
  const tried = [];
  const importPlaywright = async () => ({
    chromium: { launch: async (opts) => { tried.push({ channel: opts.channel, exec: opts.executablePath }); if (tried.length < 2) throw new Error('no'); return { ok: true }; } },
  });
  const b = await launchChrome({ headless: false, env: {}, importPlaywright });
  assert.deepEqual(b, { ok: true });
  assert.equal(tried.length, 2, 'bundled fails, channel chrome succeeds');
  assert.equal(tried[0].channel, undefined);
  assert.equal(tried[1].channel, 'chrome');
});

test('rbi: loadRbiPage with a display launches headed with Docker args and cleans up', async () => {
  const m = fakeBrowser();
  await withDisplay(':0', async () => {
    const r = await loadRbiPage({ headless: false, deps: { launch: m.launch, startXvfb: async () => { throw new Error('must not start'); }, pollMs: 1 } });
    assert.equal(r.state, 'listing');
  });
  assert.equal(m.calls.opts.headless, false);
  assert.deepEqual(m.calls.opts.args, ['--no-sandbox', '--disable-dev-shm-usage']);
  assert.equal(m.calls.closed, 1);
  assert.equal(m.calls.stopped, 0);
});

test('rbi: loadRbiPage without DISPLAY starts Xvfb, passes DISPLAY to the launch, and stops both', async () => {
  const m = fakeBrowser();
  await withDisplay(undefined, async () => {
    const r = await loadRbiPage({ headless: false, deps: { launch: m.launch, startXvfb: async () => m.xvfb, pollMs: 1 } });
    assert.equal(r.state, 'listing');
  });
  assert.equal(m.calls.opts.env.DISPLAY, ':99');
  assert.equal(m.calls.opts.headless, false);
  assert.equal(m.calls.closed, 1);
  assert.equal(m.calls.stopped, 1);
});

test('rbi: loadRbiPage closes the browser and stops Xvfb when navigation fails', async () => {
  const m = fakeBrowser({ gotoErr: new Error('net::ERR_TIMED_OUT') });
  await withDisplay(undefined, async () => {
    await assert.rejects(loadRbiPage({ headless: false, deps: { launch: m.launch, startXvfb: async () => m.xvfb, pollMs: 1 } }), /ERR_TIMED_OUT/);
  });
  assert.equal(m.calls.closed, 1);
  assert.equal(m.calls.stopped, 1);
});

test('rbi: loadRbiPage closes everything on a timeout too', async () => {
  const m = fakeBrowser({ probe: { rows: 0, captcha: false }, html: '<html>challenge</html>' });
  await withDisplay(undefined, async () => {
    const r = await loadRbiPage({ headless: false, deps: { launch: m.launch, startXvfb: async () => m.xvfb, waitMs: 0, pollMs: 1 } });
    assert.equal(r.state, 'timeout');
  });
  assert.equal(m.calls.closed, 1);
  assert.equal(m.calls.stopped, 1);
});

test('rbi: no DISPLAY and no Xvfb gives state no-display, launches nothing, and fetch returns zero jobs', async () => {
  let launched = 0;
  const launch = async () => { launched++; };
  await withDisplay(undefined, async () => {
    const r = await loadRbiPage({ headless: false, deps: { launch, startXvfb: async () => null } });
    assert.equal(r.state, 'no-display');
  });
  assert.equal(launched, 0);
  const jobs = await rbi.fetch({ now: NOW }, { loadPage: async () => ({ state: 'no-display', html: '' }) });
  assert.deepEqual(jobs, []);
});

test('rbi: headless mode does not need a display or Xvfb', async () => {
  const m = fakeBrowser();
  let xvfbCalls = 0;
  await withDisplay(undefined, async () => {
    const r = await loadRbiPage({ headless: true, deps: { launch: m.launch, startXvfb: async () => { xvfbCalls++; return m.xvfb; }, pollMs: 1 } });
    assert.equal(r.state, 'listing');
  });
  assert.equal(xvfbCalls, 0);
  assert.equal(m.calls.opts.headless, true);
  assert.equal(m.calls.opts.env, process.env);
});
