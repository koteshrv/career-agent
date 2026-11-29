import test from 'node:test';
import assert from 'node:assert/strict';
import workstream, {
  resolveWorkstreamBoard,
  assertWorkstreamUrl,
  parseWorkstreamCards,
} from '../../sources/providers/workstream.mjs';

test('id and resolveWorkstreamBoard / detect', () => {
  assert.equal(workstream.id, 'workstream');
  const d = workstream.detect({ careers_url: 'https://www.workstream.us/j/965a796b' });
  assert.deepEqual(d, { url: 'https://www.workstream.us/j/965a796b/positions' });

  assert.equal(resolveWorkstreamBoard({ board: '965a796b' }), '965a796b');
  assert.equal(resolveWorkstreamBoard({ workstream: { board: '062be02e' } }), '062be02e');
  assert.equal(resolveWorkstreamBoard({ careers_url: 'https://www.workstream.us/j/3a856bab/culvers/positions' }), '3a856bab');
  assert.equal(resolveWorkstreamBoard({ careers_url: 'https://evil.com/jobs' }), null);
});

test('assertWorkstreamUrl guards allowed hosts', () => {
  assert.equal(
    assertWorkstreamUrl('https://www.workstream.us/j/965a796b/positions'),
    'https://www.workstream.us/j/965a796b/positions'
  );
  assert.throws(() => assertWorkstreamUrl('http://www.workstream.us/'), /forbidden url protocol/);
  assert.throws(() => assertWorkstreamUrl('https://evil.com/'), /forbidden url host/);
});

test('parseWorkstreamCards extracts cards and fields', () => {
  const html = `
    <html><body>
      <div class="position-card">
        <a href="https://www.workstream.us/j/965a796b/moxies/toronto/server-b8dc419f?locale=en">Server</a>
        <span class="tag">Part-time</span>
        <div class="position-address">123 Yonge St, Toronto, ON</div>
        <div class="position-short-desc">Energetic server wanted for busy shift.</div>
      </div>
      <div class="position-card">
        <a href="https://www.workstream.us/j/965a796b/moxies/toronto/server-b8dc419f?locale=en">Server</a>
      </div>
      <div class="position-card">
        <a href="https://www.workstream.us/j/965a796b/moxies/toronto/cook-c9dc1234">Line Cook</a>
        <span class="tag">Full-time</span>
        <div class="position-address">456 King St, Toronto, ON</div>
      </div>
    </body></html>
  `;
  const jobs = parseWorkstreamCards(html, 'Moxies');
  assert.equal(jobs.length, 2);
  assert.deepEqual(jobs[0], {
    title: 'Server',
    url: 'https://www.workstream.us/j/965a796b/moxies/toronto/server-b8dc419f',
    company: 'Moxies',
    location: '123 Yonge St, Toronto, ON',
    description: 'Energetic server wanted for busy shift.',
    employment_type: 'part_time',
  });
  assert.equal(jobs[1].title, 'Line Cook');
  assert.equal(jobs[1].employment_type, 'full_time');
});
