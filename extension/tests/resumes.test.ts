import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { saveResume, getResume, listResumeMetas, chooseAccountResume, chooseExtensionResume, getAccountResumeId } from '../src/lib/storage';

const pdf = (name: string) => ({ name, type: 'application/pdf', size: 3, data: 'JVBE', updatedAt: '2026-11-27T00:00:00Z' });

describe('Upload resume choice', () => {
  it('replaces a draft sent again, and switches between extension and account resumes', async () => {
    await saveResume(pdf('Oracle-resume.pdf'));
    await saveResume(pdf('Stripe-resume.pdf'));
    await saveResume(pdf('Oracle-resume.pdf'));
    const metas = await listResumeMetas();
    assert.equal(metas.length, 2);
    assert.equal((await getResume())?.name, 'Oracle-resume.pdf');

    await chooseAccountResume('acct-1');
    assert.equal(await getResume(), null, 'no extension PDF is attached, so autofill downloads the account one');
    assert.equal(await getAccountResumeId(), 'acct-1');

    await chooseExtensionResume(metas.find((m) => m.name === 'Stripe-resume.pdf')!.id);
    assert.equal((await getResume())?.name, 'Stripe-resume.pdf');
    assert.equal(await getAccountResumeId(), null);
  });
});
