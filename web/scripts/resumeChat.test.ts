import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyReply, forApi, newChat, parseChat, undoTurn, UNDO_KEEP, type ChatDraft, type DraftChat } from '../src/lib/resumeChat.ts';
import type { TailoredResume } from '../src/lib/tailoredResume.ts';

const resume = (summary: string): TailoredResume => ({ name: 'Asha', headline: '', contact: [], summary, skills: ['Go'], experience: [], education: [] });
const job = { job: { title: 'SRE', company: 'Acme', description: 'Run things' } };
const chat = (): DraftChat => newChat({ draft_token: 't', chat_turns: 50 }, job)!;
const reply = (summary?: string) => ({ reply: 'ok', ...(summary ? { resume: resume(summary) } : {}), edits: [], changes: ['Shortened the summary.'], rejected: [], warnings: [], turns_left: 49 });

test('newChat: none without a token (an older API), the token and job kept otherwise', () => {
  assert.equal(newChat({}, job), null);
  assert.deepEqual(chat(), { token: 't', turnsLeft: 50, job, turns: [] });
});

test('forApi sends the last 20 turns, each cut to 2000 chars, and says when a change was undone', () => {
  const turns = Array.from({ length: 25 }, (_, i) => ({ role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant', content: `m${i}` }));
  const out = forApi([...turns, { role: 'user', content: 'x'.repeat(3000) }]);
  assert.equal(out.length, 20);
  assert.equal(out[19].content.length, 2000);
  assert.deepEqual(Object.keys(out[0]), ['role', 'content']); // no undo snapshots or changes go up
  assert.match(forApi([{ role: 'assistant', content: 'Cut it.', undone: true }])[0].content, /undid/);
});

test('applyReply keeps the draft before a change for Undo, and none when nothing changed', () => {
  const before: ChatDraft = { resume: resume('Long. Summary.') };
  const c = { ...chat(), turns: [{ role: 'user' as const, content: 'shorter' }] };
  const changed = applyReply(c, before, reply('Long.'));
  assert.deepEqual(changed.draft, { resume: resume('Long.') });
  assert.deepEqual(changed.chat.turns[1].before, before);
  assert.equal(changed.chat.turnsLeft, 49);
  const same = applyReply(c, before, reply('Long. Summary.'));
  assert.equal(same.draft, null);
  assert.equal(same.chat.turns[1].before, undefined);
  assert.deepEqual(applyReply(c, { tex: 'a' }, { ...reply(), tex: 'b' }).draft, { tex: 'b' });
});

test(`only the last ${UNDO_KEEP} changing turns keep an undo snapshot`, () => {
  let c = chat();
  let d: ChatDraft = { resume: resume('0') };
  for (let i = 1; i <= UNDO_KEEP + 3; i++) {
    const out = applyReply(c, d, reply(String(i)));
    c = out.chat;
    d = out.draft!;
  }
  assert.equal(c.turns.filter((t) => t.before).length, UNDO_KEEP);
  assert.equal(c.turns[0].before, undefined);
});

test('undoTurn restores the draft before that turn and marks it and every later change undone', () => {
  const a = applyReply(chat(), { resume: resume('0') }, reply('1'));
  const b = applyReply(a.chat, a.draft!, reply('2'));
  const u = undoTurn(b.chat, 0)!;
  assert.deepEqual(u.draft, { resume: resume('0') });
  assert.deepEqual(u.chat.turns.map((t) => t.undone), [true, true]);
  assert.equal(undoTurn(u.chat, 0), null); // already undone
  assert.equal(undoTurn(u.chat, 5), null);
});

test('parseChat: a stored chat round-trips through JSON; an older draft or junk is null', () => {
  const c = applyReply(chat(), { resume: resume('0') }, reply('1')).chat;
  assert.deepEqual(parseChat(JSON.parse(JSON.stringify(c))), c);
  assert.equal(parseChat(undefined), null);
  assert.equal(parseChat({ token: '', turns: [], job, turnsLeft: 1 }), null);
  assert.equal(parseChat({ token: 't', turns: 'no', job, turnsLeft: 1 }), null);
});
