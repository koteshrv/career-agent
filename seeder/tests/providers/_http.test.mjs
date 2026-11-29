// Unit tests for _http.mjs Cloudflare challenge detection and JSON endpoint handling.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isCloudflareChallenge, fetchJson } from '../../sources/providers/_http.mjs';

test('isCloudflareChallenge detects challenge indicators', () => {
  assert.equal(isCloudflareChallenge('Just a moment...'), true);
  assert.equal(isCloudflareChallenge('<title>Just a moment...</title>'), true);
  assert.equal(isCloudflareChallenge('challenges.cloudflare.com/turnstile/v0/api.js'), true);
  assert.equal(isCloudflareChallenge('Cloudflare Ray ID ... challenge-running'), true);
  assert.equal(isCloudflareChallenge('plain text', new Headers({ 'cf-mitigated': 'challenge' })), true);
  assert.equal(isCloudflareChallenge('{"jobs": []}'), false);
  assert.equal(isCloudflareChallenge('{"jobs": [{"content": "solve a cloudflare challenge"}]}'), false);
});

test('fetchJson throws HttpError (status 403, cloudflare challenge) on Just a moment challenge', async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('<!DOCTYPE html><html><head><title>Just a moment...</title></head><body>Checking your browser</body></html>', {
    status: 200,
    headers: { 'content-type': 'text/html' },
  });
  try {
    await assert.rejects(
      fetchJson('https://example.com/api/jobs'),
      (err) => {
        assert.equal(err.status, 403);
        assert.match(err.message, /cloudflare challenge/i);
        assert.ok(err.body.includes('Just a moment'));
        return true;
      }
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('fetchJson throws HttpError (status 403, cloudflare challenge) on cf-mitigated header', async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('Blocked', {
    status: 200,
    headers: { 'cf-mitigated': 'challenge' },
  });
  try {
    await assert.rejects(
      fetchJson('https://example.com/api/jobs'),
      (err) => {
        assert.equal(err.status, 403);
        assert.match(err.message, /cloudflare challenge/i);
        return true;
      }
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('fetchJson throws HttpError (status 403, cloudflare challenge) on Turnstile body', async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('<div class="cf-turnstile" data-sitekey="..."></div>', {
    status: 200,
    headers: { 'content-type': 'text/html' },
  });
  try {
    await assert.rejects(
      fetchJson('https://example.com/api/jobs'),
      (err) => {
        assert.equal(err.status, 403);
        assert.match(err.message, /cloudflare challenge/i);
        return true;
      }
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('fetchJson throws HttpError on generic HTML response rather than SyntaxError', async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('<!DOCTYPE html><html><body>Error</body></html>', {
    status: 200,
    headers: { 'content-type': 'text/html' },
  });
  try {
    await assert.rejects(
      fetchJson('https://example.com/api/jobs'),
      (err) => {
        assert.equal(err.status, 403);
        assert.match(err.message, /cloudflare challenge/i);
        assert.notEqual(err.name, 'SyntaxError');
        return true;
      }
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('fetchJson parses valid JSON successfully', async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ ok: true, count: 5 }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
  try {
    const res = await fetchJson('https://example.com/api/jobs');
    assert.deepEqual(res, { ok: true, count: 5 });
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('fetchJson accepts a JSON body whose job description contains "<html>"', async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ data: [{ mediumDescription: '<html><head></head><body><p>Role</p></body></html>' }] }), { status: 200 });
  try {
    const res = await fetchJson('https://example.com/api/jobs');
    assert.match(res.data[0].mediumDescription, /^<html>/);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('fetchJson throws SyntaxError on non-HTML malformed JSON', async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('not valid json and not html {', {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
  try {
    await assert.rejects(
      fetchJson('https://example.com/api/jobs'),
      (err) => {
        assert.equal(err.name, 'SyntaxError');
        return true;
      }
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});
