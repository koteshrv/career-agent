import { describe, expect, it } from 'vitest';
import { namesOf, redactPii, restorePii } from '../src/saas/pii-redact';

const red = (t: string, names?: string[]) => redactPii(t, { names });

describe('redactPii', () => {
  it('redacts emails, repeating placeholders for repeats', () => {
    const { text, map } = red('Mail a.b+x@mail.example.co.in or c@d.io; again a.b+x@mail.example.co.in.');
    expect(text).toBe('Mail [EMAIL] or [EMAIL_2]; again [EMAIL].');
    expect(map['[EMAIL]']).toBe('a.b+x@mail.example.co.in');
  });

  it.each([
    '+91 98765 43210', '+91-98765-43210', '9876543210', '+1 (415) 555-0132', '(415) 555-0132', '415.555.0132',
    '+44 20 7946 0958', '+49 30 901820',
  ])('redacts phone %s', (p) => {
    const { text } = red(`Call ${p} today`);
    expect(text).toBe('Call [PHONE] today');
  });

  it.each([
    'Worked 2018-2023 and 2019 - 2021 at Acme', 'Joined 2021-05-12, left 12/03/2022', 'Salary 12,00,000 INR, expected 1,500,000',
    'CTC 18 LPA, up to $150,000 or 120000 USD', '5+ years of Python, 3.5 yrs Go, 10 years', 'Ref ID 1500000 2000000',
    'Grew revenue 300% to 1234567890123', 'Skills: C++, Node.js 20, k8s 1.29.4', 'Team of 12 across 4 offices in 2024',
    'Version 2.0.1-rc.3 shipped', 'Stack: Postgres 16, Redis 7, 99.95% uptime',
  ])('leaves %s untouched', (t) => {
    expect(red(t).text).toBe(t);
  });

  it('redacts LinkedIn, GitHub and personal-site URLs but not company sites', () => {
    const { text } = red('See https://www.linkedin.com/in/jane-doe/, github.com/janedoe/repo and https://jane.netlify.app. Apply at https://careers.acme.com/jobs/1');
    expect(text).toBe('See [LINKEDIN], [GITHUB] and [URL]. Apply at https://careers.acme.com/jobs/1');
  });

  it('redacts street-address lines only', () => {
    const t = '- 221B Baker Street, London NW1\nAddress: Flat 4, Green Park Colony, Pune 411001\n12 years leading platform teams\nBuilt a Main Street checkout flow';
    const { text } = red(t);
    expect(text).toBe('- [ADDRESS]\n[ADDRESS_2]\n12 years leading platform teams\nBuilt a Main Street checkout flow');
  });

  it('redacts the full name (any case) but not a bare first name or other words', () => {
    const { text } = red('JANE  DOE is a PM. Jane likes data. Jane Doerr and Jane Doe.', ['Jane Doe']);
    expect(text).toBe('[NAME] is a PM. Jane likes data. Jane Doerr and [NAME].');
    expect(red('Jane Doe', ['Jane']).text).toBe('Jane Doe');
  });

  it('keeps skills and companies intact', () => {
    const t = 'Skills: React, TypeScript, AWS. Companies: Google, Zoho, Tata Consultancy Services. Bangalore, India';
    expect(red(t).text).toBe(t);
  });
});

describe('restorePii', () => {
  it('round-trips', () => {
    const src = 'Jane Doe\njane@x.com | +91 98765 43210 | linkedin.com/in/jane\n12 MG Road, Bengaluru\nI earned 12,00,000 in 2022-2023.';
    const { text, map } = red(src, ['Jane Doe']);
    expect(text).not.toMatch(/jane@x|98765|linkedin\.com|MG Road|Jane Doe/);
    expect(restorePii(text, map)).toBe(src);
  });

  it('restores inside a JSON reply with escaping', () => {
    const { map } = red('Address: 5 O\\Hara "Road"');
    const reply = JSON.stringify({ body: 'Hi [ADDRESS] [EMAIL_9]' });
    expect(JSON.parse(restorePii(reply, map, { json: true })).body).toBe('Hi Address: 5 O\\Hara "Road" [EMAIL_9]');
  });

  it('is a no-op for an empty map', () => {
    expect(restorePii('Hi [EMAIL]', {})).toBe('Hi [EMAIL]');
  });
});

describe('namesOf', () => {
  it('reads name variants', () => {
    expect(namesOf({ fullName: ' A B ' }, { firstName: 'C', lastName: 'D' }, null, 5)).toEqual(['A B', 'C D']);
  });
});
