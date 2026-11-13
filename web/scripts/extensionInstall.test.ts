import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canInstallExtension } from '../src/lib/extensionInstall.ts';

test('only desktop Chromium can install the extension', () => {
  assert.equal(canInstallExtension('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'), true);
  assert.equal(canInstallExtension('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36 Edg/130.0'), true);
  assert.equal(canInstallExtension('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36'), false);
  assert.equal(canInstallExtension('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 CriOS/130.0 Mobile/15E148'), false);
  assert.equal(canInstallExtension('Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0'), false);
  assert.equal(canInstallExtension('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15'), false);
});
