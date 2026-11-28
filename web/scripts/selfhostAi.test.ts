import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aiInput, aiProblem, presetFor } from '../src/lib/selfhostAi.ts';

test('a saved config maps back to its preset, and an unknown OpenAI-compatible URL is "custom"', () => {
  assert.equal(presetFor({ kind: 'gemini' }), 'gemini');
  assert.equal(presetFor({ kind: 'none' }), 'none');
  assert.equal(presetFor({ kind: 'openai_compat', base_url: 'http://host.docker.internal:8765/v1/' }), 'bridge');
  assert.equal(presetFor({ kind: 'openai_compat', base_url: 'https://api.groq.com/openai/v1' }), 'groq');
  assert.equal(presetFor({ kind: 'openai_compat', base_url: 'http://my.box:9000/v1' }), 'custom');
});

test('the PUT body carries base_url only for OpenAI-compatible and leaves a blank key out', () => {
  assert.deepEqual(aiInput('none', { baseUrl: 'x', model: 'x', apiKey: 'x' }), { kind: 'none' });
  assert.deepEqual(aiInput('gemini', { baseUrl: '', model: ' gemini-2.5-flash ', apiKey: '' }), { kind: 'gemini', model: 'gemini-2.5-flash' });
  assert.deepEqual(aiInput('ollama', { baseUrl: 'http://h:11434/v1/', model: 'llama3.1', apiKey: ' k ' }), { kind: 'openai_compat', base_url: 'http://h:11434/v1', model: 'llama3.1', api_key: 'k' });
});

test('a form is blocked for a missing address, model or key, unless the server already holds the key', () => {
  assert.match(aiProblem('custom', { baseUrl: 'localhost', model: 'm', apiKey: '' }, false), /server address/);
  assert.match(aiProblem('ollama', { baseUrl: 'http://h/v1', model: '', apiKey: '' }, false), /model/);
  assert.match(aiProblem('gemini', { baseUrl: '', model: 'm', apiKey: '' }, false), /API key/);
  assert.equal(aiProblem('gemini', { baseUrl: '', model: 'm', apiKey: '' }, true), '');
  assert.equal(aiProblem('none', { baseUrl: '', model: '', apiKey: '' }, false), '');
});

test('the CLI bridge always needs its key (it answers 401 without one), model "default"', () => {
  const bridge = { baseUrl: 'http://host.docker.internal:8765/v1', model: 'default', apiKey: '' };
  assert.equal(aiProblem('bridge', bridge, false), 'Paste the bridge key.');
  assert.equal(aiProblem('bridge', bridge, true), '');
  assert.deepEqual(aiInput('bridge', { ...bridge, apiKey: ' bk ' }), { kind: 'openai_compat', base_url: 'http://host.docker.internal:8765/v1', model: 'default', api_key: 'bk' });
});
