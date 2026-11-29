import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mergeJobs } from '../src/lib/jobscan';
import { extractGreenhouse } from '../src/lib/extractors/greenhouse';

const job = (o: object) => ({ title: 'T', company: 'C', location: '', url: 'https://x.com/a', atsType: 'generic' as const, ...o });

describe('merging what each frame reports', () => {
  it('takes the posting from the ATS frame, the text from the longest frame and the tab URL for another site', () => {
    const top = job({ title: 'Careers', company: 'Gruve', url: 'https://gruve.ai/careers/?gh_jid=1', description: 'x'.repeat(900) });
    const frame = job({ title: 'L2 Cloud Engineer', company: 'Job_app', atsType: 'greenhouse', url: 'https://job-boards.greenhouse.io/embed/job_app?for=gruve&validityToken=abc', description: 'short' });
    const m = mergeJobs([top, frame], 'https://gruve.ai/careers/?gh_jid=1#apply')!;
    assert.equal(m.title, 'L2 Cloud Engineer');
    assert.equal(m.company, 'Gruve');
    assert.equal(m.url, 'https://gruve.ai/careers/?gh_jid=1');
    assert.equal(m.description!.length, 900);
  });
  it('prefers the ATS frame over the company page that also reads as Greenhouse (gh_jid in its URL)', () => {
    const top = job({ title: 'Shape the future with Gruve', company: 'Static', atsType: 'greenhouse', url: 'https://gruve.ai/careers/?gh_jid=1' });
    const frame = job({ title: 'L2 Cloud Engineer', company: 'Gruve', atsType: 'greenhouse', url: 'https://job-boards.greenhouse.io/embed/job_app?for=gruve&token=1' });
    for (const jobs of [[top, frame], [frame, top]]) {
      const m = mergeJobs(jobs, 'https://gruve.ai/careers/?gh_jid=1')!;
      assert.equal(m.title, 'L2 Cloud Engineer');
      assert.equal(m.company, 'Gruve');
    }
  });
  it('is the same job whichever frame answers first', () => {
    const a = job({ title: 'A', atsType: 'greenhouse', url: 'https://gruve.ai/p' }), b = job({ title: 'Careers', url: 'https://gruve.ai/p' });
    assert.deepEqual(mergeJobs([a, b], 'https://gruve.ai/p'), mergeJobs([b, a], 'https://gruve.ai/p'));
  });
  it('reads the company from the embed URL', () => {
    document_free();
    function document_free() {
      const doc = { querySelector: () => null } as unknown as Document;
      const j = extractGreenhouse('https://job-boards.greenhouse.io/embed/job_app?for=gruve&token=1', doc)!;
      assert.equal(j.company, 'Gruve');
    }
  });
});
