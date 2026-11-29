import { describe, it, expect } from 'vitest';
import { parseQuery, filtersFromParams, SKILL_COUNT } from '../src/search/nlquery.js';

const f = (q: string) => parseQuery(q).filters;
const t = (q: string) => parseQuery(q).text;

describe('headline examples', () => {
  it('java backend bangalore 3-5 yrs 20 lpa remote ok', () => {
    expect(parseQuery('java backend bangalore 3-5 yrs 20 lpa remote ok')).toEqual({
      text: 'backend',
      filters: { cities: ['Bengaluru'], country: 'IN', yoe_min: 3, yoe_max: 5, salary_lpa_min: 20, remote: true, skills: ['java'], job_category: 'software_engineering' },
      explain: ['Salary: ₹20 LPA+', 'Experience: 3–5 years', 'Remote OK', 'City: Bengaluru', 'Category: Software engineering', 'Skill: java'],
    });
  });
  it('fresher data analyst pune', () => {
    expect(f('fresher data analyst pune')).toMatchObject({ fresher: true, yoe_min: 0, yoe_max: 1, cities: ['Pune'], job_category: 'data_ai' });
    expect(t('fresher data analyst pune')).toBe('data analyst');
  });
  it('product manager fintech mumbai notice 30 days', () => {
    expect(f('product manager fintech mumbai notice 30 days')).toMatchObject({ job_category: 'product', cities: ['Mumbai'], notice_max_days: 30 });
    expect(t('product manager fintech mumbai notice 30 days')).toBe('product manager fintech');
  });
  it('devops gcc hyderabad', () => {
    expect(f('devops gcc hyderabad')).toMatchObject({ job_category: 'devops_cloud', company_type: 'gcc', cities: ['Hyderabad'] });
  });
  it('internship react', () => {
    expect(f('internship react')).toEqual({ employment_type: 'internship', skills: ['react'] });
    expect(t('internship react')).toBe('');
  });
  it('sales bengaluru 8 lpa', () => {
    expect(f('sales bengaluru 8 lpa')).toMatchObject({ job_category: 'sales', cities: ['Bengaluru'], salary_lpa_min: 8 });
    expect(t('sales bengaluru 8 lpa')).toBe('');
  });
});

describe('cities', () => {
  it.each([
    ['bangalore', 'Bengaluru'], ['Bengaluru', 'Bengaluru'], ['blr', 'Bengaluru'], ['gurgaon', 'Gurugram'], ['Gurugram', 'Gurugram'],
    ['bombay', 'Mumbai'], ['madras', 'Chennai'], ['calcutta', 'Kolkata'], ['secunderabad', 'Hyderabad'], ['vizag', 'Visakhapatnam'],
    ['trivandrum', 'Thiruvananthapuram'], ['cochin', 'Kochi'], ['poona', 'Pune'], ['mysore', 'Mysuru'], ['new delhi', 'Delhi'],
    ['baroda', 'Vadodara'], ['noida', 'Noida'], ['coimbatore', 'Coimbatore'], ['jaipur', 'Jaipur'], ['chandigarh', 'Chandigarh'],
  ])('%s -> %s', (alias, canon) => {
    const r = parseQuery(`python ${alias}`);
    expect(r.filters.cities).toEqual([canon]);
    expect(r.filters.country).toBe('IN');
    expect(r.text).toBe('');
  });
  it('NCR expands to the satellite cities', () => {
    expect(f('delhi ncr').cities).toEqual(['Delhi', 'Gurugram', 'Noida', 'Ghaziabad', 'Faridabad']);
    expect(f('ncr').cities).toContain('Gurugram');
  });
  it('several cities', () => {
    expect(f('java bangalore or pune').cities).toEqual(['Bengaluru', 'Pune']);
    expect(t('java bangalore or pune')).toBe('');
    expect(f('analyst mumbai, chennai').cities).toEqual(['Mumbai', 'Chennai']);
  });
  it('"in" and "naukri" are dropped, India sets the country only', () => {
    expect(t('naukri in pune')).toBe('');
    expect(f('python jobs in india')).toEqual({ country: 'IN', skills: ['python'] });
  });
  it('city names inside longer words are not matched', () => {
    expect(f('punebased').cities).toBeUndefined();
    expect(f('goal oriented').cities).toBeUndefined(); // "goa" inside "goal"
  });
});

describe('experience', () => {
  it.each([
    ['3-5 yrs', 3, 5], ['3 to 5 years', 3, 5], ['2–4 years experience', 2, 4], ['5-3 yrs', 3, 5], ['1-2 yoe', 1, 2],
  ])('range %s', (q, lo, hi) => { expect(f(`backend ${q}`)).toMatchObject({ yoe_min: lo, yoe_max: hi }); });
  it('open-ended', () => {
    expect(f('java 4+ years')).toMatchObject({ yoe_min: 4 });
    expect(f('java 4+ years').yoe_max).toBeUndefined();
    expect(f('java 4 plus years').yoe_min).toBe(4);
    expect(f('java 6 yrs+').yoe_min).toBe(6);
    expect(f('java over 7 years').yoe_min).toBe(7);
    expect(f('java up to 3 years')).toMatchObject({ yoe_max: 3 });
  });
  it('single value is an exact', () => { expect(f('java 3 years')).toMatchObject({ yoe_min: 3, yoe_max: 3 }); });
  it('bare 0-1', () => { expect(f('react 0-1')).toMatchObject({ yoe_min: 0, yoe_max: 1 }); expect(t('react 0-1')).toBe(''); });
  it.each(['fresher', 'freshers', 'entry level', 'entry-level', 'new grad', 'fresh graduate', 'campus hire'])('%s is fresher', (w) => {
    expect(f(`${w} developer`)).toMatchObject({ fresher: true, yoe_min: 0, yoe_max: 1 });
  });
  it('explain text for experience', () => {
    expect(parseQuery('3-5 yrs').explain).toEqual(['Experience: 3–5 years']);
    expect(parseQuery('4+ years').explain).toEqual(['Experience: 4+ years']);
  });
});

describe('seniority', () => {
  it.each([
    ['senior', 'senior'], ['sr', 'senior'], ['sr.', 'senior'], ['junior', 'entry'], ['jr', 'entry'], ['lead', 'lead'], ['tech lead', 'lead'],
    ['team lead', 'lead'], ['principal', 'lead'], ['staff engineer', 'lead'], ['director', 'director'], ['head of', 'director'], ['vp', 'director'],
    ['cto', 'executive'], ['mid level', 'mid'], ['mid-level', 'mid'],
  ])('%s -> %s', (w, sen) => { expect(f(`${w} java`).seniority).toBe(sen); });
  it('"lead" in lead generation / lead gen is not seniority', () => {
    expect(f('lead generation executive').seniority).toBeUndefined();
    expect(f('lead generation executive').job_category).toBe('sales');
    expect(f('lead-gen specialist').seniority).toBeUndefined();
    expect(f('lead qualification').seniority).toBeUndefined();
  });
  it('"staff" alone (staff nurse) and "leads" are not seniority', () => {
    expect(f('staff nurse').seniority).toBeUndefined();
    expect(f('sales leads').seniority).toBeUndefined();
  });
  it('the seniority word leaves the text', () => { expect(t('senior gardener')).toBe('gardener'); });
  it('manager stays in the title text', () => { expect(f('engineering manager').seniority).toBeUndefined(); expect(t('engineering manager')).toBe('engineering manager'); });
});

describe('salary', () => {
  it.each([
    ['20 lpa', 20, undefined], ['20LPA', 20, undefined], ['20 lakhs', 20, undefined], ['₹18L', 18, undefined], ['18l', 18, undefined],
    ['1.5 cr', 150, undefined], ['2 crore', 200, undefined], ['rs 12 lakh', 12, undefined], ['inr 30 lpa', 30, undefined],
    ['15-25 lpa', 15, 25], ['15 to 25 LPA', 15, 25], ['₹15L-25L', 15, 25], ['10-12 lakhs', 10, 12], ['25-15 lpa', 15, 25],
    ['upto 30 lpa', undefined, 30], ['under 12 lpa', undefined, 12], ['above 20 lpa', 20, undefined], ['min 10 lpa', 10, undefined],
    ['ctc 12', 12, undefined], ['salary 8-10', 8, 10], ['ctc 15 lakhs', 15, undefined], ['package upto 40', undefined, 40],
  ] as const)('%s', (q, lo, hi) => {
    const r = f(`java ${q}`);
    expect(r.salary_lpa_min).toBe(lo);
    expect(r.salary_lpa_max).toBe(hi);
  });
  it('salary text is removed', () => { expect(t('java 20 lpa')).toBe(''); });
  it('explain', () => {
    expect(parseQuery('15-25 lpa').explain).toEqual(['Salary: ₹15–25 LPA']);
    expect(parseQuery('20 lpa').explain).toEqual(['Salary: ₹20 LPA+']);
    expect(parseQuery('upto 30 lpa').explain).toEqual(['Salary: up to ₹30 LPA']);
  });
  it('numbers that are not salary stay out of the filters', () => {
    for (const q of ['top 10 startups', '20 openings', 'python 3', 'web3 developer', 'sde 2', 'ctc 1500000', '2024 batch']) {
      const r = f(q);
      expect(r.salary_lpa_min, q).toBeUndefined();
      expect(r.salary_lpa_max, q).toBeUndefined();
    }
    expect(t('20 openings')).toBe('20');
    expect(t('sde 2')).toContain('2');
  });
  it('salary does not eat experience nor vice versa', () => {
    const r = f('java 3-5 yrs 20 lpa');
    expect(r).toMatchObject({ yoe_min: 3, yoe_max: 5, salary_lpa_min: 20 });
  });
  it('"rs" inside a word is not a rupee sign', () => { expect(f('3-5 yrs 20 lpa')).toMatchObject({ yoe_min: 3, salary_lpa_min: 20 }); expect(t('3-5 yrs 20 lpa')).toBe(''); });
});

describe('notice period', () => {
  it.each([
    ['notice 30 days', 30], ['notice period 60 days', 60], ['notice 15', 15], ['notice period of 2 months', 60], ['30 days notice', 30],
    ['1 month notice', 30], ['notice upto 45 days', 45], ['notice 2 weeks', 14],
  ])('%s -> %d', (q, d) => { expect(f(`java ${q}`).notice_max_days).toBe(d); expect(t(`java ${q}`)).toBe(''); });
  it.each(['immediate joiner', 'immediate joiners', 'immediate joining', 'join immediately'])('%s -> 0', (q) => {
    expect(f(`java ${q}`).notice_max_days).toBe(0);
  });
  it('does not disturb experience days', () => { expect(f('java 3 years notice 30 days')).toMatchObject({ yoe_min: 3, notice_max_days: 30 }); });
});

describe('work mode and employment type', () => {
  it('remote', () => { expect(f('react remote')).toMatchObject({ workplace: 'remote', remote: true }); });
  it('remote ok is only an allowance', () => {
    const r = f('react pune remote ok');
    expect(r.remote).toBe(true);
    expect(r.workplace).toBeUndefined();
    expect(f('react remote friendly').workplace).toBeUndefined();
    expect(f('react wfh ok').workplace).toBeUndefined();
  });
  it('wfh / work from home / fully remote', () => {
    for (const q of ['wfh', 'work from home', 'fully remote', '100% remote']) expect(f(`java ${q}`).workplace, q).toBe('remote');
  });
  it('hybrid and onsite', () => {
    expect(f('java hybrid').workplace).toBe('hybrid');
    expect(f('java onsite').workplace).toBe('onsite');
    expect(f('java on-site').workplace).toBe('onsite');
    expect(f('java work from office').workplace).toBe('onsite');
  });
  it.each([
    ['intern', 'internship'], ['internship', 'internship'], ['interns', 'internship'], ['contract', 'contract'], ['contractual', 'contract'],
    ['freelance', 'contract'], ['c2h', 'contract'], ['part time', 'part_time'], ['part-time', 'part_time'], ['full time', 'full_time'], ['permanent', 'full_time'],
  ])('%s -> %s', (w, v) => { expect(f(`design ${w}`).employment_type).toBe(v); });
  it('intern is also seniority, internship is not', () => {
    expect(f('intern java').seniority).toBe('intern');
    expect(f('internship java').seniority).toBeUndefined();
  });
  it('international / internal are not intern', () => { expect(f('international sales').employment_type).toBeUndefined(); expect(f('internal audit').employment_type).toBeUndefined(); });
});

describe('company type', () => {
  it.each([
    ['gcc', 'gcc'], ['global capability center', 'gcc'], ['product based', 'product'], ['product-based', 'product'], ['product companies', 'product'],
    ['startup', 'startup'], ['startups', 'startup'], ['mnc', 'mnc'], ['service based', 'service'], ['it services', 'service'],
  ])('%s -> %s', (w, v) => { expect(f(`java ${w}`).company_type).toBe(v); expect(t(`java ${w}`)).toBe(''); });
  it('"product" as a role is a category, not a company type', () => {
    expect(f('product manager').company_type).toBeUndefined();
    expect(f('product manager').job_category).toBe('product');
  });
});

describe('skills', () => {
  it.each([
    ['js', 'javascript'], ['javascript', 'javascript'], ['k8s', 'kubernetes'], ['sfdc', 'salesforce'], ['ml', 'machine learning'],
    ['reactjs', 'react'], ['node.js', 'node.js'], ['nodejs', 'node.js'], ['c++', 'c++'], ['c#', 'c#'], ['.net', '.net'], ['dotnet', '.net'],
    ['golang', 'golang'], ['postgres', 'postgresql'], ['power bi', 'power bi'], ['aws', 'aws'], ['springboot', 'spring boot'], ['ci/cd', 'ci/cd'],
    ['genai', 'generative ai'], ['sklearn', 'scikit-learn'],
  ])('%s -> %s', (w, c) => { const r = parseQuery(`${w} pune`); expect(r.filters.skills).toEqual([c]); expect(r.text).toBe(''); });
  it('several skills, deduped, in order', () => {
    expect(f('java spring boot kafka js javascript').skills).toEqual(['java', 'spring boot', 'kafka', 'javascript']);
  });
  it('java is not javascript, and the other way round', () => {
    expect(f('javascript').skills).toEqual(['javascript']);
    expect(f('java').skills).toEqual(['java']);
  });
  it('a name that starts like a skill stays text', () => {
    expect(f('Java Bazaar')).toEqual({});
    expect(t('Java Bazaar')).toBe('java bazaar');
    expect(f('swift bank').skills).toBeUndefined();
  });
  it('single letters and plain words are not skills', () => {
    for (const q of ['go to market', 'r&d', 'c suite', 'go getter', 'express delivery', 'chef']) expect(f(q).skills, q).toBeUndefined();
  });
  it('skill list is large', () => { expect(SKILL_COUNT).toBeGreaterThanOrEqual(300); });
});

describe('category', () => {
  it.each([
    ['sales', 'sales'], ['marketing', 'marketing'], ['recruiter', 'hr'], ['accountant', 'finance'], ['devops', 'devops_cloud'],
    ['sre', 'devops_cloud'], ['qa', 'qa_testing'], ['sdet', 'qa_testing'], ['cyber security', 'security'], ['data scientist', 'data_ai'],
    ['ui designer', 'design'], ['product manager', 'product'], ['backend', 'software_engineering'], ['mechanical', 'core_engineering'],
    ['customer support', 'customer_support'],
  ])('%s -> %s', (w, c) => { expect(f(`${w} pune`).job_category).toBe(c); });
  it('pure category words leave the text, role words stay', () => {
    expect(t('sales manager pune')).toBe('manager');
    expect(t('devops engineer')).toBe('devops engineer');
  });
  it('salesforce is a skill, not sales', () => {
    expect(f('salesforce developer')).toMatchObject({ skills: ['salesforce'], job_category: 'software_engineering' });
  });
});

describe('noise, Hinglish and edge cases', () => {
  it('naukri and friends are ignored', () => {
    expect(t('naukri')).toBe('');
    expect(t('java developer naukri chahiye pune me')).toBe('developer');
    expect(t('python jobs hai')).toBe('');
  });
  it('unknown words stay in order', () => { expect(t('quantum gardener bangalore')).toBe('quantum gardener'); });
  it('empty / junk input', () => {
    expect(parseQuery('')).toEqual({ text: '', filters: {}, explain: [] });
    expect(parseQuery('   ')).toEqual({ text: '', filters: {}, explain: [] });
    expect(parseQuery(undefined as unknown as string).text).toBe('');
    expect(() => parseQuery('((( ))) ??? ### 1e999 +++')).not.toThrow();
  });
  it('is case-insensitive', () => { expect(f('JAVA BANGALORE REMOTE')).toMatchObject({ skills: ['java'], cities: ['Bengaluru'], workplace: 'remote' }); });
  it('dangling and/or connectors are trimmed', () => { expect(t('java or python')).toBe(''); expect(t('sales and marketing analyst')).toContain('analyst'); });
  it('very long input is bounded', () => { expect(() => parseQuery('java '.repeat(20000))).not.toThrow(); });
  it('explain has one entry per understood thing', () => {
    expect(parseQuery('senior java pune 20 lpa').explain).toEqual(['Salary: ₹20 LPA+', 'Seniority: Senior', 'City: Pune', 'Skill: java']);
  });
  it('the full kitchen sink', () => {
    const r = parseQuery('Senior React Native developer in Gurgaon 5-8 yrs 25-40 LPA hybrid notice 30 days product based');
    expect(r.filters).toEqual({
      notice_max_days: 30, salary_lpa_min: 25, salary_lpa_max: 40, yoe_min: 5, yoe_max: 8, seniority: 'senior', workplace: 'hybrid',
      company_type: 'product', cities: ['Gurugram'], country: 'IN', job_category: 'software_engineering', skills: ['react native'],
    });
    expect(r.text).toBe('developer');
  });
});

describe('multi-word queries', () => {
  it('parses azure apim as api management skill rather than azure + orphan apim', () => {
    const r = parseQuery('azure apim');
    expect(r.filters.skills).toEqual(['api management']);
    expect(r.text).toBe('');
    expect(r.explain).toEqual(['Skill: api management']);
  });

  it('parses azure api management as api management skill', () => {
    const r = parseQuery('azure api management');
    expect(r.filters.skills).toEqual(['api management']);
    expect(r.text).toBe('');
    expect(r.explain).toEqual(['Skill: api management']);
  });

  it('parses azure apim python into api management and python skills', () => {
    const r = parseQuery('azure apim python');
    expect(r.filters.skills).toEqual(['api management', 'python']);
    expect(r.text).toBe('');
    expect(r.explain).toEqual(['Skill: api management', 'Skill: python']);
  });

  it('parses azure alone as azure skill only when no longer alias matches', () => {
    const r = parseQuery('azure');
    expect(r.filters.skills).toEqual(['azure']);
    expect(r.text).toBe('');
    expect(r.explain).toEqual(['Skill: azure']);
  });

  it('parses github actions as skill rather than github + actions', () => {
    const r = parseQuery('github actions');
    expect(r.filters.skills).toEqual(['github actions']);
    expect(r.text).toBe('');
    expect(r.explain).toEqual(['Skill: github actions']);
  });

  it('parses github alone as github skill', () => {
    const r = parseQuery('github');
    expect(r.filters.skills).toEqual(['github']);
    expect(r.text).toBe('');
    expect(r.explain).toEqual(['Skill: github']);
  });

  it('parses react native developer as react native skill and developer role', () => {
    const r = parseQuery('react native developer');
    expect(r.filters.skills).toEqual(['react native']);
    expect(r.filters.job_category).toBe('software_engineering');
    expect(r.text).toBe('developer');
  });

  it('parses react alone as react skill', () => {
    const r = parseQuery('react');
    expect(r.filters.skills).toEqual(['react']);
    expect(r.text).toBe('');
    expect(r.explain).toEqual(['Skill: react']);
  });

  it('parses spring boot and spring correctly', () => {
    const rBoot = parseQuery('spring boot');
    expect(rBoot.filters.skills).toEqual(['spring boot']);
    expect(rBoot.text).toBe('');

    const rSpring = parseQuery('spring');
    expect(rSpring.filters.skills).toEqual(['spring boot']);
    expect(rSpring.text).toBe('');
  });

  it('parses power bi and machine learning correctly', () => {
    const rBi = parseQuery('power bi');
    expect(rBi.filters.skills).toEqual(['power bi']);
    expect(rBi.text).toBe('');

    const rMl = parseQuery('machine learning');
    expect(rMl.filters.skills).toEqual(['machine learning']);
    expect(rMl.filters.job_category).toBe('data_ai');
    expect(rMl.text).toBe('');
  });

  it('parses java spring boot as skills without dangling text', () => {
    const r = parseQuery('java spring boot');
    expect(r.filters.skills).toEqual(['java', 'spring boot']);
    expect(r.text).toBe('');
  });

  it('parses devops hyderabad into category and city without losing role', () => {
    const r = parseQuery('devops hyderabad');
    expect(r.filters.cities).toEqual(['Hyderabad']);
    expect(r.filters.job_category).toBe('devops_cloud');
    expect(r.text).toBe('devops');
  });

  it('parses react native as skill', () => {
    const r = parseQuery('react native');
    expect(r.filters.skills).toEqual(['react native']);
    expect(r.text).toBe('');
  });
});

describe('filtersFromParams seniority and job_category lists', () => {
  it('parses single values into arrays', () => {
    expect(filtersFromParams({ seniority: 'senior' }).seniority).toEqual(['senior']);
    expect(filtersFromParams({ job_category: 'data_ai' }).job_category).toEqual(['data_ai']);
  });

  it('parses comma-separated values into sorted, trimmed, lower-case, deduplicated arrays', () => {
    expect(filtersFromParams({ seniority: ' Senior , mid , senior ' }).seniority).toEqual(['mid', 'senior']);
    expect(filtersFromParams({ job_category: 'software-engineering, Data AI' }).job_category).toEqual(['data_ai', 'software_engineering']);
  });

  it('caps at max 8 values', () => {
    const sen = 'intern,entry,mid,senior,lead,director,executive,staff_level,ninth_value';
    const parsed = filtersFromParams({ seniority: sen }).seniority;
    expect(parsed).toHaveLength(8);
  });

  it('silently ignores invalid values matching /^[a-z_]{1,32}$/', () => {
    expect(filtersFromParams({ seniority: 'senior,123bad!,mid' }).seniority).toEqual(['mid', 'senior']);
    expect(filtersFromParams({ seniority: '123bad!' }).seniority).toBeUndefined();
    expect(filtersFromParams({ job_category: 'data_ai,@bad!' }).job_category).toEqual(['data_ai']);
    expect(filtersFromParams({ job_category: 'super_long_invalid_category_name_that_exceeds_thirty_two_chars' }).job_category).toBeUndefined();
  });

  it('is order-insensitive and produces sorted arrays for stable cache keys', () => {
    const a = filtersFromParams({ seniority: 'mid,senior', job_category: 'software_engineering,data_ai' });
    const b = filtersFromParams({ seniority: 'senior,mid', job_category: 'data_ai,software_engineering' });
    expect(a.seniority).toEqual(b.seniority);
    expect(a.job_category).toEqual(b.job_category);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('handles array inputs gracefully', () => {
    expect(filtersFromParams({ seniority: ['mid', 'senior'] }).seniority).toEqual(['mid', 'senior']);
    expect(filtersFromParams({ job_category: ['software_engineering', 'data_ai'] }).job_category).toEqual(['data_ai', 'software_engineering']);
  });
});

describe('quoted phrases and exact phrase search', () => {
  it('leaves quoted text intact without splitting, stripping, or re-interpreting inside quotes', () => {
    // "java developer" must not turn into a java skill filter plus leftover
    const r1 = parseQuery('"java developer"');
    expect(r1.text).toBe('"java developer"');
    expect(r1.filters).toEqual({});
    expect(r1.explain).toEqual([]);

    const r2 = parseQuery('"spring boot" remote 20 lpa');
    expect(r2.text).toBe('"spring boot"');
    expect(r2.filters).toMatchObject({ remote: true, workplace: 'remote', salary_lpa_min: 20 });

    const r3 = parseQuery('"bengaluru" developer');
    expect(r3.text).toBe('"bengaluru" developer');
    expect(r3.filters.cities).toBeUndefined(); // city inside quote is not extracted as a filter
    expect(r3.filters.job_category).toBe('software_engineering');
  });

  it('unclosed quote is treated as plain text', () => {
    const r = parseQuery('"java developer');
    expect(r.filters.skills).toEqual(['java']);
    expect(r.filters.job_category).toBe('software_engineering');
  });

  it('empty quotes are ignored', () => {
    const r = parseQuery('"" java');
    expect(r.filters.skills).toEqual(['java']);
    expect(r.text).toBe('');
  });
});
