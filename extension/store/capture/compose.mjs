// Frames the raw, uncropped captures (full browser viewport + real side panel) in the listing layout.
import { createRequire } from 'node:module';
import fs from 'node:fs';
const { chromium } = createRequire('~/.npm/_npx/9833c18b2d85bc59/node_modules/')('playwright-core');
const RAW = process.argv[2], OUT = process.argv[3];
const mark = '<svg width=34 height=34 viewBox="0 0 24 24"><rect x=".5" y=".5" width="23" height="23" rx="6.5" fill="#fff" stroke="#000" stroke-opacity=".16"/><g fill=none stroke-width=2.7 stroke-linecap=round stroke-linejoin=round stroke=#0b0b0b><path d="M6.4 6.6 11.8 12l-5.4 5.4" stroke-opacity=".5"/><path d="M12.4 6.6 17.8 12l-5.4 5.4"/></g></svg>';
const S = [
  ['01-job', 'screenshot-1-read-the-job', 'Read any job posting in the side panel', 'Title, company, skills and requirements, pulled from the page you are on.'],
  ['03-score', 'screenshot-2-ai-fit-score', 'Know your fit before you apply', 'An AI score against your own profile, with the reasons behind it.'],
  ['05-filled-top', 'screenshot-3-one-click-autofill', 'Fill job applications in one click', 'Your details and resume PDF on Greenhouse, Lever, Ashby and Workday. You review and submit.'],
  ['07-report', 'screenshot-4-ai-draft-answers', 'Review every field before you submit', 'See exactly what was filled, and draft answers to open questions with AI.'],
  ['11-web-pipeline', 'screenshot-5-track-applications', 'Track every job you save and apply to', 'Applied jobs land in your pipeline with follow-up reminders, in the panel and on careeragent.fyi.', 'careeragent.fyi/pipeline'],
];
const b = await chromium.launch({ executablePath: '~/.cache/ms-playwright/chromium_headless_shell-1148/chrome-linux/headless_shell' });
const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
for (const [raw, name, h, s, url] of S) {
  const img = 'data:image/png;base64,' + fs.readFileSync(`${RAW}/${raw}.png`).toString('base64');
  await p.setContent(`<style>*{box-sizing:border-box;margin:0}body{width:1280px;height:800px;background:linear-gradient(#fafaf9,#eceeec);font-family:'Google Sans',sans-serif;color:#0b0b0b;position:relative;overflow:hidden}
h1{position:absolute;left:60px;top:26px;font-size:42px;font-weight:600;letter-spacing:-.02em}.s{position:absolute;left:60px;top:84px;font-size:20px;color:#5b5f66}
.l{position:absolute;right:60px;top:34px;display:flex;gap:10px;align-items:center;font-size:24px}.w{font-weight:500;color:#6b6f76}.w b{font-weight:600;color:#0b0b0b}
.f{position:absolute;left:150px;top:124px;width:980px;height:652px;background:#fff;border-radius:12px;box-shadow:0 0 0 1px rgba(0,0,0,.1),0 20px 50px -15px rgba(0,0,0,.3);overflow:hidden}
.bar{height:36px;background:#f1f3f4;display:flex;align-items:center;padding:0 14px;gap:7px;border-bottom:1px solid #dadce0}.d{width:11px;height:11px;border-radius:50%;background:#ccc}
.u{margin-left:12px;height:24px;width:520px;background:#fff;border-radius:12px;font:13px 'Google Sans',sans-serif;color:#444;padding:4px 12px}
.f img{display:block;width:980px;height:616px}</style>
<h1>${h}</h1><p class=s>${s}</p><div class=l>${mark}<span class=w>career<b>agent</b>.fyi</span></div>
<div class=f><div class=bar><i class=d></i><i class=d></i><i class=d></i><div class=u>${url || 'job-boards.greenhouse.io/embed/job_app?for=gruve'}</div></div><img src="${img}"></div>`);
  await p.waitForTimeout(200);
  await p.screenshot({ path: `${OUT}/${name}-1280x800.png` });
}
await b.close();
