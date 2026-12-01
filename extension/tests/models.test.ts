import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { listModels } from '../src/lib/providers';

const reply = (body: unknown, ok = true) => (async () => ({ ok, json: async () => body })) as unknown as typeof fetch;
const cfg = (kind: 'gemini' | 'anthropic' | 'openai_compat') => ({ kind, apiKey: 'k12345678', model: 'm', baseUrl: '' });

describe('listModels', () => {
  it('gemini: only models that can generate text, without the models/ prefix', async () => {
    const f = reply({ models: [{ name: 'models/gemini-flash', supportedGenerationMethods: ['generateContent'] }, { name: 'models/embed', supportedGenerationMethods: ['embedContent'] }] });
    assert.deepEqual(await listModels(cfg('gemini'), f), ['gemini-flash']);
  });
  it('openai-compatible and anthropic: the data[].id list; errors give []', async () => {
    assert.deepEqual(await listModels(cfg('openai_compat'), reply({ data: [{ id: 'gpt-5-mini' }, { id: 'bad id!' }] })), ['gpt-5-mini']);
    assert.deepEqual(await listModels(cfg('anthropic'), reply({ data: [{ id: 'claude-haiku-5-5' }] })), ['claude-haiku-5-5']);
    assert.deepEqual(await listModels(cfg('anthropic'), reply({}, false)), []);
  });
});

import { presetOf } from '../src/lib/mode';
it('presetOf tells the providers apart by kind and address', () => {
  const c = (kind: any, baseUrl: string) => ({ kind, apiKey: '', model: '', baseUrl });
  assert.equal(presetOf(c('gemini', '')).id, 'gemini');
  assert.equal(presetOf(c('openai_compat', '')).id, 'openai');
  assert.equal(presetOf(c('openai_compat', 'https://openrouter.ai/api/v1/')).id, 'openrouter');
  assert.equal(presetOf(c('openai_compat', 'http://localhost:8765/v1')).id, 'bridge');
  assert.equal(presetOf(c('openai_compat', 'http://localhost:11434/v1')).id, 'ollama');
  assert.equal(presetOf(c('openai_compat', 'https://')).id, 'custom');
  assert.equal(presetOf(c('openai_compat', 'https://example.com/v1')).id, 'custom');
});
