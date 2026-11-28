import { test } from 'node:test';
import assert from 'node:assert/strict';
import { approxTokens, embedChoice, embedProblem, enrichEstimate, enrichPhaseText, enrichProblem } from '../src/lib/enrichment.ts';

test('the cost/time warning scales with what is pending and the daily cap', () => {
  assert.deepEqual(enrichEstimate(1820, 200), { tokensIn: 6_370_000, tokensOut: 728_000, days: 10 });
  assert.deepEqual(enrichEstimate(0, 200), { tokensIn: 0, tokensOut: 0, days: 0 });
  assert.equal(approxTokens(6_370_000), '6.4M');
  assert.equal(approxTokens(728_000), '728k');
  assert.equal(approxTokens(900), '900');
});

test('the embeddings form needs what each provider needs', () => {
  const f = { baseUrl: '', model: '', apiKey: '' };
  assert.match(embedProblem('same', f, false, 'anthropic'), /no embeddings endpoint/);
  assert.match(embedProblem('same', f, false, 'openai_compat'), /embedding model/);
  assert.equal(embedProblem('same', f, false, 'gemini'), '');
  assert.match(embedProblem('ollama', { ...f, model: 'nomic-embed-text' }, false), /server address/);
  assert.equal(embedProblem('ollama', { baseUrl: 'http://host.docker.internal:11434', model: 'nomic-embed-text', apiKey: '' }, false), '');
  assert.match(embedProblem('gemini', { ...f, model: 'gemini-embedding-2' }, false), /API key/);
  assert.equal(embedProblem('gemini', { ...f, model: 'gemini-embedding-2' }, true), '');
  assert.equal(embedChoice('gemini').model, 'gemini-embedding-2');
});

test('form numbers and phase text', () => {
  assert.equal(enrichProblem(20, 200), '');
  assert.match(enrichProblem(0, 200), /Batch size/);
  assert.match(enrichProblem(20, 1.5), /daily limit/);
  assert.equal(enrichPhaseText({ phase: 'waiting' } as never), 'Waiting: the provider asked us to slow down');
});
