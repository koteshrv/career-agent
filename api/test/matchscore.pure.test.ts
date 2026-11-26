import { describe, expect, it } from 'vitest';
import { experiencePenalty, seniorityPenalty, experiencePart, profileYoeRange, spread, jobSkills, jobYears, matchScore, skillKey, skillParts, skillSpellings, KNOBS } from '../src/saas/matchscore';

const me = { skills: ['Python', 'Node.js', 'Go', 'K8s', 'GCP'], target_roles: ['Machine Learning Engineer'], total_yoe: 4 };

describe('matchScore: skills', () => {
  it('is job-centric: share of the job skills the candidate has, with have/missing lists', () => {
    const r = matchScore(me, { title: 'x', skills: ['python', 'NodeJS', 'Golang', 'Rust'] }, null);
    expect(r).toMatchObject({ skills_matched: 3, skills_total: 4, skills_missing: ['Rust'] });
    expect(r.skills_have).toEqual(['python', 'NodeJS', 'Golang']);
  });
  it('treats the usual variants as equal', () => {
    for (const [a, b] of [['Node.js', 'node'], ['nodejs', 'Node JS'], ['go', 'golang'], ['k8s', 'Kubernetes'], ['gcp', 'Google Cloud'], ['aws', 'Amazon Web Services'], ['Vue.js', 'vue'], ['C++', 'c++']]) {
      expect(skillKey(a), `${a} = ${b}`).toBe(skillKey(b));
    }
    expect(skillKey('C++')).not.toBe(skillKey('C'));
    expect(skillKey('Java')).not.toBe(skillKey('JavaScript'));
  });
  it('canonicalizes skill aliases from skills.json and counts them as have-skills in matchScore', () => {
    const pairs: [string, string][] = [
      ['JS', 'JavaScript'],
      ['Postgres', 'PostgreSQL'],
      ['k8s', 'Kubernetes'],
      ['reactjs', 'React'],
    ];
    for (const [alias, canonical] of pairs) {
      expect(skillKey(alias), `${alias} = ${canonical}`).toBe(skillKey(canonical));
      // candidate has alias, job has canonical
      const r1 = matchScore({ skills: [alias] }, { skills: [canonical] }, null);
      expect(r1.skills_matched).toBe(1);
      expect(r1.skills_have).toEqual([canonical]);
      expect(r1.skills_missing).toEqual([]);

      // candidate has canonical, job has alias
      const r2 = matchScore({ skills: [canonical] }, { skills: [alias] }, null);
      expect(r2.skills_matched).toBe(1);
      expect(r2.skills_have).toEqual([alias]);
      expect(r2.skills_missing).toEqual([]);
    }
  });
  it('prevents false match between c and c++', () => {
    expect(skillKey('c')).not.toBe(skillKey('c++'));
    expect(skillKey('C')).not.toBe(skillKey('C++'));

    const r1 = matchScore({ skills: ['c'] }, { skills: ['c++'] }, null);
    expect(r1.skills_matched).toBe(0);
    expect(r1.skills_have).toEqual([]);
    expect(r1.skills_missing).toEqual(['c++']);

    const r2 = matchScore({ skills: ['c++'] }, { skills: ['c'] }, null);
    expect(r2.skills_matched).toBe(0);
    expect(r2.skills_have).toEqual([]);
    expect(r2.skills_missing).toEqual(['c']);
  });
  it('caps the lists at 8 and dedupes the job list', () => {
    const many = Array.from({ length: 12 }, (_, i) => `Tool${i}`);
    const r = matchScore({ skills: ['python'] }, { skills: ['Python', 'python', ...many] }, null);
    expect(r).toMatchObject({ skills_total: 13, skills_matched: 1 });
    expect(r.skills_missing).toHaveLength(8);
  });
  it('without a job list falls back to whole-word hits in title+description out of min(profile skills, 8)', () => {
    const r = matchScore({ skills: ['Python', 'Go', 'Kafka'] }, { title: 'ML Engineer', description: 'Python at Google. Apache Kafka.' }, null);
    expect(r).toMatchObject({ skills_matched: 2, skills_total: 3, skills_missing: [] }); // not Go inside Google
    expect(r.skills_have).toEqual(['Python', 'Kafka']);
    const ten = Array.from({ length: 10 }, (_, i) => `s${i}`);
    expect(matchScore({ skills: ten }, { description: 's0 s1' }, null).skills_total).toBe(8);
  });
  it('fallback sees aliases in text', () => {
    expect(matchScore({ skills: ['Kubernetes', 'Go'] }, { description: 'We run k8s and golang.' }, null).skills_matched).toBe(2);
  });
  it('no skills anywhere leaves the part out', () => {
    expect(matchScore({ skills: [] }, { title: 'x' }, null)).toMatchObject({ match: 0, skills_matched: null, skills_total: 0 });
  });
});

describe('matchScore: title', () => {
  const t = (title: string, roles = me.target_roles) => matchScore({ target_roles: roles }, { title }, null).match;
  it('exact phrase is 1, partial overlap is a share, filler is ignored', () => {
    expect(t('Senior Machine Learning Engineer')).toBe(83); // a full match is 83, not 100 (spread)
    expect(t('Backend Engineer')).toBe(50); // "engineer" of [ml, engineer] (machine learning -> ml)
    expect(t('Chef')).toBe(0);
    expect(t('Head of Platform', ['Head of Platform'])).toBe(83);
  });
  it('knows ml, ai, sre, swe, dev and mgr', () => {
    expect(t('ML Engineer')).toBe(83);
    expect(t('AI Engineer', ['Artificial Intelligence Engineer'])).toBe(83);
    expect(t('SRE', ['Site Reliability Engineer'])).toBe(50);
    expect(t('Software Engineer II', ['SWE'])).toBe(83);
    expect(t('Python Developer', ['Python Dev'])).toBe(83);
    expect(t('Product Manager', ['Product Mgr'])).toBe(83);
  });
});

describe('matchScore: experience', () => {
  const e = (yoe: number, yoe_min: number | null, yoe_max: number | null) => matchScore({ total_yoe: yoe, yoe_pref_min: yoe, yoe_pref_max: yoe }, { yoe_min, yoe_max }, null).match; // an exact-years range, to test the mechanism
  it('in range is 1; a year under the minimum costs 6 points', () => {
    expect(e(4, 3, 5)).toBe(83);
    expect(e(2, 3, 5)).toBe(77);
    expect(e(6, 3, 5)).toBe(83);
    expect(e(9, 5, null)).toBe(83);
  });
  it('below the minimum falls off, floored at 0', () => {
    expect(e(3, 5, 8)).toBe(48); // 1 - 2/5 = 60, minus 12 for two years under
    expect(e(1, 5, 8)).toBe(0); // 20 minus the capped 24
    expect(e(0, 2, 3)).toBe(0);
  });
  it('far above the maximum is 0.4', () => {
    expect(e(12, 2, 4)).toBe(40);
    expect(e(4, 0, 2)).toBe(40); // 4 years for a 0-2 year job
  });
  it('leaves the part out without job or profile years', () => {
    expect(matchScore({ total_yoe: 4, skills: ['a'] }, { skills: ['a', 'b'] }, null).match).toBe(50);
    expect(matchScore({ skills: ['a'] }, { skills: ['a', 'b'], yoe_min: 9 }, null).match).toBe(50);
  });
  it('a fresher counts as 0 years', () => {
    expect(matchScore({ fresher: true }, { yoe_min: 5 }, null).match).toBe(0);
  });
});

describe('matchScore: weights, bonus, labels', () => {
  it('weights skills 0.5, title 0.3, experience 0.2', () => {
    // skills 1, title 0, experience 1 -> (0.5 + 0.2) / 1.0
    expect(matchScore({ skills: ['a'], target_roles: ['Chef'], total_yoe: 3 }, { title: 'Dev', skills: ['a'], yoe_min: 3 }, null).match).toBe(70);
    // skills 0, title 1, experience 0.5 missing -> only the two: 0.3 / 0.8
    expect(matchScore({ skills: ['a'], target_roles: ['Dev'] }, { title: 'Dev', skills: ['b'] }, null).match).toBe(38);
  });
  it('similarity is only a bonus of up to 10 points, 0 below 0.6 and full at 0.8', () => {
    const base = { skills: ['a'] }, job = { skills: ['a', 'b'] }; // 50
    expect(matchScore(base, job, null).match).toBe(50);
    expect(matchScore(base, job, 0.55).match).toBe(50);
    expect(matchScore(base, job, 0.7).match).toBe(55);
    expect(matchScore(base, job, 0.95).match).toBe(60);
    expect(matchScore({}, {}, 0.8).match).toBe(10); // alone
    expect(matchScore({ skills: ['a'] }, { skills: ['a'] }, 0.9).match).toBe(84); // spread, never 100
  });
  it('labels: >=75 strong, 60-74 good, 40-59 fair, else low', () => {
    const m = (have: number) => matchScore({ skills: ['a', 'b', 'c', 'd'] }, { skills: ['a', 'b', 'c', 'd'].map((s, i) => (i < have ? s : s + 'zz')) }, null);
    expect([m(4), m(3), m(2), m(1), m(0)].map((r) => r.match_label)).toEqual(['strong', 'good', 'fair', 'low', 'low']);
    const sixty = matchScore({ skills: ['a', 'b', 'c'] }, { skills: ['a', 'b', 'c', 'd', 'e'] }, null);
    expect([sixty.match, sixty.match_label]).toEqual([60, 'good']);
  });
});

describe('skill coverage bar', () => {
  it('7 of 21 job skills is not full marks; all of a short list still is', () => {
    const mine = ['s0', 's1', 's2', 's3', 's4', 's5', 's6'];
    const long = matchScore({ skills: mine }, { skills: Array.from({ length: 21 }, (_, i) => `s${i}`) }, null);
    expect(long.match).toBeLessThan(100);
    expect(long.match).toBe(76); // 7 / 9
    expect(matchScore({ skills: mine }, { skills: mine }, null).match).toBe(83);
  });
});

describe('job metadata helpers', () => {
  it('unions tech_stack, required_skills and rules.skills, deduped', () => {
    expect(jobSkills({ tech_stack: ['Node.js', 'Go'], required_skills: ['nodejs', 'SQL'], rules: { skills: ['golang', 'AWS'] } }))
      .toEqual(['Node.js', 'Go', 'SQL', 'AWS']);
    expect(jobSkills(null)).toEqual([]);
    expect(jobSkills({ tech_stack: 'x', required_skills: [1, null] })).toEqual([]);
  });
  it('years: the AI field wins over rules, per key; junk is ignored', () => {
    expect(jobYears({ yoe_min: 3, rules: { yoe_min: 12, yoe_max: 15 } })).toEqual({ yoe_min: 3, yoe_max: 15 });
    expect(jobYears({ rules: { yoe_min: 'ten' } })).toEqual({ yoe_min: null, yoe_max: null });
  });
});

describe('stage 1 skill spellings (for jobs.skills &&)', () => {
  it('splits a profile entry into its skills', () => {
    expect(skillParts(['AWS (ECS, Lambda, SQS, RDS)', 'CI/CD', ' aws ', ''])).toEqual(['AWS', 'ECS', 'Lambda', 'SQS', 'RDS', 'CI/CD', 'CI', 'CD']);
  });
  it('gives the lower-cased spellings skillKey treats as the same skill, aliases included', () => {
    const s = skillSpellings(skillParts(['Spring Boot', 'Node.js', 'K8s', 'Go', 'C++']));
    for (const v of ['spring boot', 'spring-boot', 'springboot', 'node.js', 'nodejs', 'node', 'k8s', 'kubernetes', 'go', 'golang', 'c++']) {
      expect(s, v).toContain(v);
    }
    expect(s.every((v) => v === v.toLowerCase().trim())).toBe(true);
    expect(s).not.toContain('c');
    expect(skillSpellings([])).toEqual([]);
  });
  it('expands aliases from skills.json into stage 1 spellings', () => {
    const s = skillSpellings(['JS', 'Postgres', 'reactjs']);
    expect(s).toContain('javascript');
    expect(s).toContain('js');
    expect(s).toContain('postgresql');
    expect(s).toContain('postgres');
    expect(s).toContain('react');
    expect(s).toContain('reactjs');
  });
  it('does not expand single-character aliases and bounds spellings per skill', () => {
    expect(skillSpellings(['c'])).toEqual(['c']);
    expect(skillSpellings(['r'])).toEqual(['r']);
    expect(skillSpellings(['C++'])).not.toContain('c');

    // Bounded spellings per skill
    const spellings = skillSpellings(['CAD']);
    expect(spellings.length).toBeLessThanOrEqual(30);
  });
});

describe('matchScore: seniority penalty', () => {
  const skills = ['python'];
  const four = { skills, total_yoe: 4, yoe_pref_min: 4, yoe_pref_max: 4 }, twelve = { skills, total_yoe: 12, yoe_pref_min: 12, yoe_pref_max: 12 };
  const score = (p: typeof four, title: string, extra: object = {}) => matchScore(p, { title, skills, ...extra }, null).match;

  it('ranks Head/Staff/Lead/Director roles down for a 4-year profile, in order', () => {
    const plain = score(four, 'Backend Engineer');
    const [senior, staff, head] = ['Senior Backend Engineer', 'Staff Backend Engineer', 'Head of Engineering'].map((t) => score(four, t));
    expect(plain).toBeGreaterThan(senior);
    expect(senior).toBeGreaterThan(staff);
    expect(staff).toBeGreaterThan(head);
    expect(score(four, 'Lead Engineer')).toBeLessThan(plain);
  });
  it('ranks junior roles down for a 12-year profile, not for a 4-year one', () => {
    expect(score(twelve, 'Backend Engineer Intern')).toBeLessThan(score(twelve, 'Staff Backend Engineer'));
    expect(score(twelve, 'Junior Backend Engineer')).toBeLessThan(score(twelve, 'Backend Engineer'));
    expect(score(four, 'Junior Backend Engineer')).toBeLessThan(score(four, 'Backend Engineer')); // 4 years is already past entry
  });
  it('prefers the seniority column to the title, and does nothing without years or level', () => {
    expect(score(four, 'Backend Engineer', { seniority: 'director' })).toBeLessThan(score(four, 'Backend Engineer'));
    expect(score(four, 'Head of Engineering', { seniority: 'mid' })).toBe(score(four, 'Backend Engineer'));
    expect(score({ skills }, 'Head of Engineering')).toBe(score({ skills }, 'Backend Engineer'));
    expect(score(four, 'Product Manager')).toBe(score(four, 'Backend Engineer')); // "manager" alone says nothing
  });
});

describe('KNOBS', () => {
  it('the defaults are today\'s constants, and passing them explicitly changes no score', () => {
    expect(KNOBS).toMatchObject({ wSkills: 0.5, wTitle: 0.3, wExperience: 0.2, simBonus: 10, simLow: 0.6, simSpan: 0.2, seniorityUp: 12, seniorityDown: 10, seniorityMax: 36 });
    const p = { skills: ['Python', 'Docker', 'AWS'], target_roles: ['Backend Engineer'], experience_years: 5 } as never;
    const job = { title: 'Senior Backend Engineer', skills: ['Python', 'Go'], yoe_min: 3, yoe_max: 6, seniority: 'senior' } as never;
    for (const sim of [null, 0.5, 0.8]) expect(matchScore(p, job, sim, { ...KNOBS })).toEqual(matchScore(p, job, sim));
  });
});

describe('matchScore: experience fit and the top of the scale', () => {
  const dev = { skills: ['Java', 'Spring'], target_roles: ['Java Developer'], total_yoe: 2, yoe_pref_min: 2, yoe_pref_max: 2 };
  const job = { title: 'Java Developer', skills: ['Java', 'Spring'] };
  it('a 2-year profile no longer scores the top on a 3-6 year role, nor a 4-6 year one', () => {
    const fit = matchScore(dev, { ...job, yoe_min: 1, yoe_max: 3 }, 0.8).match;
    const one = matchScore(dev, { ...job, yoe_min: 3, yoe_max: 6 }, 0.8).match;
    const two = matchScore(dev, { ...job, yoe_min: 4, yoe_max: 6 }, 0.8).match;
    expect(fit).toBeGreaterThan(one);
    expect(one).toBeGreaterThan(two);
    expect(one).toBeLessThan(fit - 5);
  });
  it('experiencePenalty: 6 points a year under the minimum, capped, none when met or unknown', () => {
    expect(experiencePenalty(2, 3)).toBe(6);
    expect(experiencePenalty(1, 9)).toBe(24);
    expect([experiencePenalty(3, 3), experiencePenalty(5, 3), experiencePenalty(2, null), experiencePenalty(undefined, 5)]).toEqual([0, 0, 0, 0]);
  });
  it('never reaches 100 and keeps order above the knee', () => {
    expect(spread(70)).toBe(70);
    expect(spread(110)).toBeLessThan(86);
    expect(spread(110)).toBeGreaterThan(83);
    expect(spread(100)).toBeLessThan(spread(105));
    expect(matchScore({ skills: ['a'], target_roles: ['Dev'], total_yoe: 3 }, { title: 'Dev', skills: ['a'], yoe_min: 1 }, 1).match).toBeLessThan(100);
    const a = matchScore(dev, { ...job, yoe_min: 1 }, 0.62).match, b = matchScore(dev, { ...job, yoe_min: 1 }, 0.8).match;
    expect(b).toBeGreaterThan(a);
  });
});

describe('matchScore: user experience range preference (yoe_pref_min / yoe_pref_max)', () => {
  it('profileYoeRange uses preferences when set (open on missing side), else total_yoe or fresher', () => {
    expect(profileYoeRange({ yoe_pref_min: 0, yoe_pref_max: 8 })).toEqual([0, 8]);
    expect(profileYoeRange({ yoe_pref_min: 3 })).toEqual([3, Infinity]);
    expect(profileYoeRange({ yoe_pref_max: 5 })).toEqual([0, 5]);
    expect(profileYoeRange({ total_yoe: 4 })).toEqual([3, 5]);
    expect(profileYoeRange({ total_yoe: 4.3 })).toEqual([4, 6]); // rounded up, minus and plus 1
    expect(profileYoeRange({ fresher: true })).toEqual([0, 1]);
    expect(profileYoeRange({})).toBeUndefined();
    // Prefs override total_yoe
    expect(profileYoeRange({ total_yoe: 10, yoe_pref_min: 1, yoe_pref_max: 4 })).toEqual([1, 4]);
  });

  it('does not penalize a job whose yoe range overlaps user range (0..8 user on a 7-year job)', () => {
    const p = { skills: ['Python'], target_roles: ['Developer'], yoe_pref_min: 0, yoe_pref_max: 8 };
    const job7 = { title: 'Senior Developer', skills: ['Python'], yoe_min: 7, seniority: 'senior' };
    const res7 = matchScore(p, job7, null);

    // Compare with a 3-year job that was always in range
    const job3 = { title: 'Senior Developer', skills: ['Python'], yoe_min: 3, seniority: 'senior' };
    const res3 = matchScore(p, job3, null);

    expect(res7.match).toBe(res3.match);
    expect(experiencePenalty([0, 8], 7)).toBe(0);
    expect(experiencePart([0, 8], 7, null)).toBe(1);
    expect(seniorityPenalty([0, 8], 'Senior Developer', 'senior')).toBe(0);
  });

  it('measures gap from nearest edge outside the range', () => {
    // Above user range: user wants 2..5, job asks for 8
    expect(experiencePenalty([2, 5], 8)).toBe((8 - 5) * 6); // 18 points (gap 3 from nearest edge 5)
    expect(experiencePart([2, 5], 8, 10)).toBe(1 - (8 - 5) / 8); // 1 - 3/8 = 0.625

    // Below user range: user wants 4..8, job asks for 0..2
    expect(experiencePenalty([4, 8], 1)).toBe(0); // user is over-qualified, not under
    expect(experiencePart([4, 8], 0, 2)).toBe(0.4); // YOE_OVER_PENALTY because lo (4) > max (2) + 1
  });

  it('seniorityPenalty uses the range of levels mapped by profileLevel', () => {
    // Range 0..8 maps to: profileLevel(0) = 1 (entry), profileLevel(8) = 3 (senior) -> levels 1..3
    expect(seniorityPenalty([0, 8], 'Dev', 'senior')).toBe(0); // level 3 in [1, 3]
    expect(seniorityPenalty([0, 8], 'Dev', 'mid')).toBe(0); // level 2 in [1, 3]
    expect(seniorityPenalty([0, 8], 'Dev', 'entry')).toBe(0); // level 1 in [1, 3]
    expect(seniorityPenalty([0, 8], 'Dev', 'intern')).toBe(0); // intern (0) < minMe (1), but minMe < 2 so 0 penalty
    // Level 4 (lead) > maxMe (3) -> gap 1 * seniorityUp (12)
    expect(seniorityPenalty([0, 8], 'Lead Dev', 'lead')).toBe(12);
    // Level 5 (director) > maxMe (3) -> gap 2 * seniorityUp (24)
    expect(seniorityPenalty([0, 8], 'Director of Eng', 'director')).toBe(24);

    // Range 5..8 maps to level 3 only (senior)
    // Job with level 1 (entry) -> gap 1 - 3 = -2, minMe (3) >= 2 -> -(-2) * 10 = 20
    expect(seniorityPenalty([5, 8], 'Junior Dev', 'entry')).toBe(20);
  });

  it('missing side open behaves correctly', () => {
    // Missing max (yoe_pref_min: 5) -> [5, Infinity]
    expect(experiencePenalty([5, Infinity], 10)).toBe(0);
    expect(experiencePart([5, Infinity], 10, 15)).toBe(1);
    expect(experiencePart([5, Infinity], null, 2)).toBe(0.4); // lo 5 > max 2 + 1

    // Missing min (yoe_pref_max: 4) -> [0, 4]
    expect(experiencePenalty([0, 4], 6)).toBe(12); // (6 - 4) * 6
    expect(experiencePart([0, 4], 6, 8)).toBe(1 - 2 / 6);
  });

  it('with no preferences the default range is total years rounded up, minus and plus 1', () => {
    const base = { skills: ['Python'], target_roles: ['Dev'], total_yoe: 4 };
    const job = { title: 'Dev', skills: ['Python'], yoe_min: 5 };
    const exact = matchScore({ ...base, yoe_pref_min: 4, yoe_pref_max: 4 }, job, null).match;
    expect(matchScore(base, job, null).match).toBeGreaterThan(exact); // a 5-year ask is inside 3..5
    expect(matchScore(base, job, null).match).toBe(matchScore({ ...base, yoe_pref_min: 3, yoe_pref_max: 5 }, job, null).match);
  });
});

describe('missing skills: soft skills are never listed', () => {
  it('keeps tech gaps, drops skills.json "other" entries', () => {
    const r = matchScore({ skills: ['Java', 'Python'] } as any, { title: 'Senior Software Engineer', skills: ['Java', 'Kafka', 'Mentoring', 'Leadership', 'UX Design'] } as any, null);
    expect(r.skills_missing).toEqual(['Kafka']);
    expect(r.skills_total).toBe(5);
  });
});
