// The oraclecloud host pin is an SSRF control: a providers.json entry must never
// be able to aim the module at an arbitrary host. Vanity hosts are allowed only
// by exact match.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — oraclecloud host pin');

const oracle = (await import(pathToFileURL(join(ROOT, 'providers/oraclecloud.mjs')).href)).default;

const accepts = async (url) => {
  try {
    await oracle.fetch({ name: 'X', careers_url: url }, { fetchJson: async () => { throw new Error('STOP'); } });
  } catch (e) {
    return !/untrusted hostname|cannot derive API URL/i.test(e.message);
  }
  return true;
};

for (const [url, want, label] of [
  ['https://abc.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/jobs', true, 'standard oracle host'],
  ['https://enterpriseplatform.dell.com/hcmUI/CandidateExperience/en/sites/careers/jobs', true, 'listed vanity host (Dell)'],
  ['https://evil.example.com/hcmUI/CandidateExperience/en/sites/CX/jobs', false, 'arbitrary host rejected'],
  ['https://enterpriseplatform.dell.com.evil.example/hcmUI/x', false, 'vanity host as a prefix of an attacker domain rejected'],
  ['https://sub.enterpriseplatform.dell.com/hcmUI/x', false, 'subdomain of a vanity host rejected'],
]) {
  const got = await accepts(url);
  if (got === want) pass(label);
  else fail(`${label}: expected ${want ? 'accepted' : 'rejected'}, got the opposite (${url})`);
}
