import { createRequire } from 'node:module';
const { chromium } = createRequire('~/.npm/_npx/9833c18b2d85bc59/node_modules/')('playwright-core');
const b = await chromium.launch({ executablePath: '~/.cache/ms-playwright/chromium_headless_shell-1148/chrome-linux/headless_shell' });
for (const [t, w, h, f] of [['s', 440, 280, 'promo-small-440x280'], ['m', 1400, 560, 'promo-marquee-1400x560']]) {
  const p = await b.newPage({ viewport: { width: w, height: h } });
  await p.goto(`file://${process.cwd()}/tile.html?t=${t}`); await p.waitForTimeout(500);
  await p.screenshot({ path: `tiles/${f}.png` });
}
await b.close();
