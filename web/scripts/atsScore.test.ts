import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeAtsScore, ATS_WEIGHTS } from '../src/lib/atsScore.ts';
import type { TailoredResume } from '../src/lib/tailoredResume.ts';

/** Helper to create a standard well-formed resume */
function makeValidResume(overrides?: Partial<TailoredResume>): TailoredResume {
  return {
    name: 'Asha Rao',
    headline: 'Senior Backend Engineer',
    contact: ['asha.rao@example.com', '+91 98765 43210', 'Bengaluru, India', 'https://linkedin.com/in/asharao'],
    summary: 'Experienced software engineer with 6+ years building distributed backend services and high-scale cloud APIs.',
    skills: ['Go', 'Python', 'PostgreSQL', 'Docker', 'Kubernetes', 'gRPC'],
    experience: [
      {
        company: 'CloudTech Systems',
        title: 'Senior Software Engineer',
        location: 'Bengaluru',
        start: 'Jan 2022',
        end: 'Present',
        bullets: [
          'Architected high-throughput microservices handling over 50,000 requests per second with 99.99% uptime.',
          'Spearheaded migration of legacy monolith to containerized Kubernetes workloads reducing compute costs by 35%.',
          'Mentored five junior engineers on concurrent systems design and automated test coverage best practices.',
        ],
      },
      {
        company: 'DataFlow Solutions',
        title: 'Backend Engineer',
        location: 'Pune',
        start: 'Jan 2019',
        end: 'Dec 2021',
        bullets: [
          'Developed REST and gRPC endpoints in Go and PostgreSQL processing millions of daily transactions.',
          'Optimized database queries and connection pooling, cutting latency by 45% across core reporting services.',
        ],
      },
    ],
    education: [
      {
        institution: 'National Institute of Technology Karnataka',
        degree: 'B.Tech',
        field: 'Computer Science and Engineering',
        year: '2019',
      },
    ],
    sections: [
      {
        title: 'Certifications',
        items: ['AWS Certified Solutions Architect – Associate', 'Certified Kubernetes Administrator (CKA)'],
      },
    ],
    ...overrides,
  };
}

test('ATS weights sum to 100', () => {
  const sum = Object.values(ATS_WEIGHTS).reduce((acc, w) => acc + w, 0);
  assert.equal(sum, 100);
});

test('perfect resume scores 100 with all checks passing', () => {
  const resume = makeValidResume();
  const res = computeAtsScore(resume);
  assert.equal(res.score, 100);
  assert.equal(res.checks.length, 8);
  for (const c of res.checks) {
    assert.equal(c.status, 'pass', `Check ${c.id} should pass but got ${c.status}: ${c.detail}`);
  }
});

test('score bounds: scores stay strictly within [0, 100]', () => {
  const emptyResume: TailoredResume = {
    name: '',
    headline: '',
    contact: [],
    summary: '',
    skills: [],
    experience: [],
    education: [],
  };
  const emptyRes = computeAtsScore(emptyResume);
  assert.ok(emptyRes.score >= 0 && emptyRes.score <= 100);

  // When every check fails (including emoji in parser_safety and 0 match in keyword_coverage)
  const allFailingResume: TailoredResume = {
    name: '',
    headline: 'Broken 🚀',
    contact: [],
    summary: '',
    skills: [],
    experience: [],
    education: [],
  };
  const allFailingRes = computeAtsScore(allFailingResume, 'Must know Rust, Elixir, Haskell, Scala, and Clojure.');
  assert.equal(allFailingRes.score, 0);
  for (const c of allFailingRes.checks) {
    assert.equal(c.status, 'fail', `Expected check ${c.id} to fail but got ${c.status}`);
  }
});

test('contact_info check: pass, warn, fail states', () => {
  // Pass: email, phone, location/link
  const passRes = computeAtsScore(makeValidResume());
  const passCheck = passRes.checks.find((c) => c.id === 'contact_info')!;
  assert.equal(passCheck.status, 'pass');

  // Warn: email present, but phone or location missing
  const warnResume = makeValidResume({ contact: ['asha@example.com'] });
  const warnRes = computeAtsScore(warnResume);
  const warnCheck = warnRes.checks.find((c) => c.id === 'contact_info')!;
  assert.equal(warnCheck.status, 'warn');
  assert.match(warnCheck.detail, /phone/);

  // Fail: email missing entirely
  const failResume = makeValidResume({ contact: ['+91 9876543210', 'Bengaluru'] });
  const failRes = computeAtsScore(failResume);
  const failCheck = failRes.checks.find((c) => c.id === 'contact_info')!;
  assert.equal(failCheck.status, 'fail');
  assert.match(failCheck.detail, /email/);
});

test('section_headings check: pass, warn, fail states', () => {
  // Pass: Summary, Experience, Education, Skills
  const passRes = computeAtsScore(makeValidResume());
  const passCheck = passRes.checks.find((c) => c.id === 'section_headings')!;
  assert.equal(passCheck.status, 'pass');

  // Warn: exactly 1 non-experience section missing (e.g. Education missing)
  const warnResume = makeValidResume({ education: [] });
  const warnRes = computeAtsScore(warnResume);
  const warnCheck = warnRes.checks.find((c) => c.id === 'section_headings')!;
  assert.equal(warnCheck.status, 'warn');
  assert.match(warnCheck.detail, /Education/);

  // Fail: Experience missing or 2+ sections missing
  const failResume = makeValidResume({ experience: [] });
  const failRes = computeAtsScore(failResume);
  const failCheck = failRes.checks.find((c) => c.id === 'section_headings')!;
  assert.equal(failCheck.status, 'fail');
});

test('roles_and_dates check: pass, format consistency warn, unparseable fail, gap warn', () => {
  // Pass
  const passRes = computeAtsScore(makeValidResume());
  const passCheck = passRes.checks.find((c) => c.id === 'roles_and_dates')!;
  assert.equal(passCheck.status, 'pass');

  // Fail: missing company or title
  const noTitleResume = makeValidResume({
    experience: [
      { company: 'Acme', title: '', location: '', start: '2020', end: 'Present', bullets: ['Built APIs.', 'Led team.'] },
    ],
  });
  const noTitleCheck = computeAtsScore(noTitleResume).checks.find((c) => c.id === 'roles_and_dates')!;
  assert.equal(noTitleCheck.status, 'fail');
  assert.match(noTitleCheck.detail, /Missing title or company/);

  // Fail: unparseable date
  const badDateResume = makeValidResume({
    experience: [
      { company: 'Acme', title: 'Developer', location: '', start: 'Springtime', end: 'Present', bullets: ['Built APIs.', 'Led team.'] },
    ],
  });
  const badDateCheck = computeAtsScore(badDateResume).checks.find((c) => c.id === 'roles_and_dates')!;
  assert.equal(badDateCheck.status, 'fail');
  assert.match(badDateCheck.detail, /Unparseable date/);

  // Warn: mixed date formats (e.g. year-only vs month-year-text)
  const mixedFormatResume = makeValidResume({
    experience: [
      { company: 'Acme', title: 'Dev', location: '', start: 'Jan 2022', end: 'Present', bullets: ['Built APIs.', 'Led team.'] },
      { company: 'Beta Corp', title: 'Junior Dev', location: '', start: '2019', end: '2021', bullets: ['Wrote code.', 'Fixed bugs.'] },
    ],
  });
  const mixedFormatCheck = computeAtsScore(mixedFormatResume).checks.find((c) => c.id === 'roles_and_dates')!;
  assert.equal(mixedFormatCheck.status, 'warn');
  assert.match(mixedFormatCheck.detail, /mixed formatting styles/);

  // Warn: gap > 12 months between consecutive roles (flagged as info/warning)
  const gapResume = makeValidResume({
    experience: [
      { company: 'Acme', title: 'Senior Dev', location: '', start: 'Jan 2023', end: 'Present', bullets: ['Built APIs.', 'Led team.'] },
      { company: 'Beta Corp', title: 'Junior Dev', location: '', start: 'Jan 2019', end: 'Dec 2020', bullets: ['Wrote code.', 'Fixed bugs.'] },
    ],
  });
  const gapCheck = computeAtsScore(gapResume).checks.find((c) => c.id === 'roles_and_dates')!;
  assert.equal(gapCheck.status, 'warn');
  assert.match(gapCheck.detail, /Timeline gap over 12 months/);
});

test('bullet_quality check: pass, empty bullets fail, fewer than 2 bullets warn, long bullets warn, no verb warn', () => {
  // Pass
  const passRes = computeAtsScore(makeValidResume());
  const passCheck = passRes.checks.find((c) => c.id === 'bullet_quality')!;
  assert.equal(passCheck.status, 'pass');

  // Fail: empty bullet string
  const emptyBulletResume = makeValidResume({
    experience: [
      { company: 'Acme', title: 'Dev', location: '', start: '2020', end: 'Present', bullets: ['Built scalable APIs.', '   '] },
    ],
  });
  const emptyBulletCheck = computeAtsScore(emptyBulletResume).checks.find((c) => c.id === 'bullet_quality')!;
  assert.equal(emptyBulletCheck.status, 'fail');
  assert.match(emptyBulletCheck.detail, /blank bullet point/);

  // Warn: fewer than 2 bullets
  const singleBulletResume = makeValidResume({
    experience: [
      { company: 'Acme', title: 'Dev', location: '', start: '2020', end: 'Present', bullets: ['Built scalable APIs.'] },
    ],
  });
  const singleBulletCheck = computeAtsScore(singleBulletResume).checks.find((c) => c.id === 'bullet_quality')!;
  assert.equal(singleBulletCheck.status, 'warn');
  assert.match(singleBulletCheck.detail, /fewer than 2 bullets/);

  // Warn: bullet over 35 words
  const longSentence = 'Spearheaded the development and deployment of enterprise systems across global distributed regions including comprehensive architectural redesign with zero downtime migrations and automated multi-cloud failover strategies ensuring uninterrupted operational continuity for financial services stakeholders nationwide across quarters.';
  const longBulletResume = makeValidResume({
    experience: [
      { company: 'Acme', title: 'Dev', location: '', start: '2020', end: 'Present', bullets: [longSentence, 'Maintained cloud infrastructure.'] },
    ],
  });
  const longBulletCheck = computeAtsScore(longBulletResume).checks.find((c) => c.id === 'bullet_quality')!;
  assert.equal(longBulletCheck.status, 'warn');
  assert.match(longBulletCheck.detail, /exceed 35 words/);

  // Warn: does not start with an action verb
  const noVerbResume = makeValidResume({
    experience: [
      { company: 'Acme', title: 'Dev', location: '', start: '2020', end: 'Present', bullets: ['Responsible for backend maintenance.', 'Also participated in meetings.'] },
    ],
  });
  const noVerbCheck = computeAtsScore(noVerbResume).checks.find((c) => c.id === 'bullet_quality')!;
  assert.equal(noVerbCheck.status, 'warn');
  assert.match(noVerbCheck.detail, /do not start with a recognized action verb/);
});

test('resume_length check: pass, summary too long warn, total length bounds', () => {
  // Pass
  const passRes = computeAtsScore(makeValidResume());
  const passCheck = passRes.checks.find((c) => c.id === 'resume_length')!;
  assert.equal(passCheck.status, 'pass');

  // Warn: summary > 80 words
  const longSummary = Array(85).fill('experienced').join(' ');
  const longSummaryResume = makeValidResume({ summary: longSummary });
  const longSummaryCheck = computeAtsScore(longSummaryResume).checks.find((c) => c.id === 'resume_length')!;
  assert.equal(longSummaryCheck.status, 'warn');
  assert.match(longSummaryCheck.detail, /Summary is 85 words/);

  // Fail: overall resume too short (< 80 words)
  const tooShortResume = makeValidResume({
    summary: 'Short.',
    skills: ['Go'],
    experience: [{ company: 'Acme', title: 'Dev', location: '', start: '2020', end: 'Present', bullets: ['Built app.', 'Tested app.'] }],
    education: [],
    sections: [],
  });
  const tooShortCheck = computeAtsScore(tooShortResume).checks.find((c) => c.id === 'resume_length')!;
  assert.equal(tooShortCheck.status, 'fail');
  assert.match(tooShortCheck.detail, /too short/);
});

test('parser_safety check: pass clean text, fail emojis or control codes', () => {
  // Pass: standard text
  const passRes = computeAtsScore(makeValidResume());
  const passCheck = passRes.checks.find((c) => c.id === 'parser_safety')!;
  assert.equal(passCheck.status, 'pass');

  // Fail: contains emojis
  const emojiResume = makeValidResume({
    headline: 'Senior Backend Engineer 🚀',
  });
  const emojiCheck = computeAtsScore(emojiResume).checks.find((c) => c.id === 'parser_safety')!;
  assert.equal(emojiCheck.status, 'fail');
  assert.match(emojiCheck.detail, /emojis or decorative pictographs/);

  // Fail: contains null byte / control character
  const controlResume = makeValidResume({
    summary: 'Engineer with skills in Go\x00 and microservices.',
  });
  const controlCheck = computeAtsScore(controlResume).checks.find((c) => c.id === 'parser_safety')!;
  assert.equal(controlCheck.status, 'fail');
  assert.match(controlCheck.detail, /unsupported control characters/);
});

test('skills_list check: pass, deduplication warn, few skills warn, empty fail', () => {
  // Pass: 3+ distinct skills
  const passRes = computeAtsScore(makeValidResume());
  const passCheck = passRes.checks.find((c) => c.id === 'skills_list')!;
  assert.equal(passCheck.status, 'pass');

  // Fail: empty skills
  const emptySkillsResume = makeValidResume({ skills: [] });
  const emptyCheck = computeAtsScore(emptySkillsResume).checks.find((c) => c.id === 'skills_list')!;
  assert.equal(emptyCheck.status, 'fail');

  // Warn: duplicate skill (case-insensitive)
  const dupeSkillsResume = makeValidResume({ skills: ['Go', 'Python', 'Docker', 'go', 'Kubernetes'] });
  const dupeCheck = computeAtsScore(dupeSkillsResume).checks.find((c) => c.id === 'skills_list')!;
  assert.equal(dupeCheck.status, 'warn');
  assert.match(dupeCheck.detail, /Duplicate skill/);

  // Warn: fewer than 3 skills
  const fewSkillsResume = makeValidResume({ skills: ['Go', 'Docker'] });
  const fewCheck = computeAtsScore(fewSkillsResume).checks.find((c) => c.id === 'skills_list')!;
  assert.equal(fewCheck.status, 'warn');
  assert.match(fewCheck.detail, /Only 2 skill\(s\) listed/);
});

test('keyword_coverage check: without JD passes; with JD evaluates coverage and missing keywords', () => {
  const resume = makeValidResume({
    skills: ['Go', 'Docker', 'PostgreSQL', 'Kubernetes', 'Python'],
  });

  // Without JD: pass
  const noJdRes = computeAtsScore(resume);
  const noJdCheck = noJdRes.checks.find((c) => c.id === 'keyword_coverage')!;
  assert.equal(noJdCheck.status, 'pass');

  // With matching JD: pass (>= 70%)
  const matchingJd = 'Looking for a Senior Backend Developer proficient in Docker, Kubernetes, PostgreSQL, and Python.';
  const matchingRes = computeAtsScore(resume, matchingJd);
  const matchingCheck = matchingRes.checks.find((c) => c.id === 'keyword_coverage')!;
  assert.equal(matchingCheck.status, 'pass');
  assert.match(matchingCheck.detail, /matched \(100%\)/);

  // With partial JD (40-69% match): warn
  const partialJd = 'Seeking an engineer skilled in Docker, Kubernetes, Python, Java, and Rust.';
  const partialRes = computeAtsScore(resume, partialJd);
  const partialCheck = partialRes.checks.find((c) => c.id === 'keyword_coverage')!;
  assert.equal(partialCheck.status, 'warn');
  assert.match(partialCheck.detail, /Missing/);

  // With low match (< 40%): fail
  const lowJd = 'Need a mobile developer experienced with Swift, Kotlin, Flutter, Android, iOS, React Native, and Objective-C.';
  const lowRes = computeAtsScore(resume, lowJd);
  const lowCheck = lowRes.checks.find((c) => c.id === 'keyword_coverage')!;
  assert.equal(lowCheck.status, 'fail');
  assert.match(lowCheck.detail, /Low target keyword coverage/);
});

test('keyword_coverage check: Cisco job post drops generic/company words and skips check when < 4 real skills', () => {
  const resume = makeValidResume();
  const ciscoJd = 'Cisco is hiring an engineer for network services. Build such test systems with team and work.';
  const res = computeAtsScore(resume, ciscoJd, { company: 'Cisco', jobTitle: 'Test Engineer' });
  const check = res.checks.find((c) => c.id === 'keyword_coverage')!;
  assert.equal(check.status, 'pass');
  assert.doesNotMatch(check.detail, /cisco|services|build|such|team|work/i);
  assert.match(check.detail, /check skipped rather than scoring noise/i);
});

test('keyword_coverage check: Cisco job post with real technical skills matches correctly', () => {
  const resume = makeValidResume({
    skills: ['Python', 'Docker', 'Kubernetes', 'PostgreSQL', 'AWS'],
  });
  const ciscoTechJd = 'Cisco is hiring a Senior Software Engineer. Build test services with team. Required skills: Python, Docker, Kubernetes, PostgreSQL, and AWS.';
  const res = computeAtsScore(resume, ciscoTechJd, { company: 'Cisco', jobTitle: 'Senior Software Engineer' });
  const check = res.checks.find((c) => c.id === 'keyword_coverage')!;
  assert.equal(check.status, 'pass');
  assert.doesNotMatch(check.detail, /cisco|services|build|such|team|work/i);
  assert.match(check.detail, /matched \(100%\)/);
});

test('every check includes a non-empty explanation', () => {
  const res = computeAtsScore(makeValidResume());
  for (const c of res.checks) {
    assert.ok(c.explanation && c.explanation.length > 15, `Check ${c.id} should have explanation`);
  }
});
