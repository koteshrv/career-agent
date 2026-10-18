// npm test (Node 23.6+ runs TypeScript directly)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalJobUrl, jobFingerprint, parseShare } from '../src/lib/share.ts';

test('canonical URL and fingerprint match the API (career-agent-api test/fingerprint-vectors.json)', async () => {
  const vectors: Array<[string, string]> = [
    ['  HTTPS://Boards.Greenhouse.IO/acme/jobs/123/  ', 'https://boards.greenhouse.io/acme/jobs/123'],
    ['https://boards.greenhouse.io/acme/jobs/123?gh_src=abc&utm_source=linkedin&utm_medium=social', 'https://boards.greenhouse.io/acme/jobs/123'],
    ['https://boards.greenhouse.io/acme/jobs/123#app', 'https://boards.greenhouse.io/acme/jobs/123'],
    ['https://jobs.lever.co/acme/5c7e1b2a-0000-4000-8000-000000000001?lever-source=LinkedIn&ref=foo', 'https://jobs.lever.co/acme/5c7e1b2a-0000-4000-8000-000000000001?lever-source=LinkedIn'],
    ['https://acme.ripplehire.com/candidate/?token=xviyQvbnyYZdGtozXoNm&lang=en&source=CAREERSITE#detail/job/12345', 'https://acme.ripplehire.com/candidate?token=xviyQvbnyYZdGtozXoNm&lang=en#detail/job/12345'],
    ['https://careers.example.com/careers/JobDetail?JobID=126739&trackingId=xyz&refId=1', 'https://careers.example.com/careers/JobDetail?JobID=126739'],
    ['https://careers.example.com/search?Source=ads&UTM_Campaign=x&q=a+b', 'https://careers.example.com/search?q=a+b'],
    ['https://careers.example.com/jobs?&&a=1&&', 'https://careers.example.com/jobs?a=1'],
    ['https://Careers.Example.com:8443/Path/With/Case/?A=B', 'https://careers.example.com:8443/Path/With/Case?A=B'],
    ['https://www.example.com/careers/jobs/42?#/route/x', 'https://www.example.com/careers/jobs/42#/route/x'],
  ];
  for (const [input, canonical] of vectors) assert.equal(canonicalJobUrl(input), canonical, input);
  assert.equal(await jobFingerprint('https://boards.greenhouse.io/acme/jobs/123/'), '3682592ef7498cb9987654e0e7b2bbb43f397d96ca5fd5022e396f07b78f8167');
  assert.equal(await jobFingerprint('https://jobs.lever.co/acme/5c7e1b2a-0000-4000-8000-000000000001/'), 'd07593b256fc2ab6288890639b2e5d6feaff9ff8ee716cdcc699f609981f5819');
});

test('a LinkedIn app share: the link is inside the text', () => {
  const s = parseShare({ text: 'Check out this job at Infosys: Senior Software Engineer https://www.linkedin.com/jobs/view/3901234567/?trackingId=abc%3D%3D&refId=x', url: '' });
  assert.equal(s.url, 'https://www.linkedin.com/jobs/view/3901234567/?trackingId=abc%3D%3D&refId=x');
  assert.equal(s.company, 'Infosys');
  assert.equal(s.title, 'Senior Software Engineer');
});

test('a Naukri share and a Chrome page-title share', () => {
  const n = parseShare({ text: 'Hi, I found this job on Naukri: Java Developer at Tata Consultancy Services. Apply here: https://www.naukri.com/job-listings-java-developer-tcs-bengaluru-3-to-5-years-181024500123.' });
  assert.equal(n.url, 'https://www.naukri.com/job-listings-java-developer-tcs-bengaluru-3-to-5-years-181024500123');
  assert.equal(n.title, 'Java Developer');
  assert.equal(n.company, 'Tata Consultancy Services');
  const c = parseShare({ title: 'Flipkart hiring Data Scientist in Bengaluru, Karnataka, India | LinkedIn', url: 'https://www.linkedin.com/jobs/view/42' });
  assert.deepEqual(c, { url: 'https://www.linkedin.com/jobs/view/42', title: 'Data Scientist', company: 'Flipkart' });
  const d = parseShare({ title: 'Backend Engineer - Razorpay', text: 'https://jobs.lever.co/razorpay/abc' });
  assert.deepEqual(d, { url: 'https://jobs.lever.co/razorpay/abc', title: 'Backend Engineer', company: 'Razorpay' });
});

test('nothing to parse: the host stands in, and a non-http link is no link', () => {
  assert.deepEqual(parseShare({ text: 'https://careers.example.com/jobs/9' }), { url: 'https://careers.example.com/jobs/9', title: 'Job on careers.example.com', company: 'careers.example.com' });
  assert.equal(parseShare({ text: 'javascript:alert(1)', url: 'javascript:alert(1)' }).url, '');
  assert.equal(parseShare({ text: 'no link here' }).url, '');
});
