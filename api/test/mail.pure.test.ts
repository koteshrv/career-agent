import { describe, expect, it } from 'vitest';
import { validateEmailSettings, verifyUnsubToken, unsubUrl, welcomeContent, winbackContent } from '../src/saas/mail';

const ID = '3f0c5f0e-1b2a-4c3d-8e9f-0a1b2c3d4e5f';

describe('email settings', () => {
  it('accepts a valid subset and rejects bad values', () => {
    expect(validateEmailSettings({ send_hour_ist: 9, winback_enabled: true })).toEqual({ send_hour_ist: 9, winback_enabled: true });
    expect(() => validateEmailSettings({ send_hour_ist: 24 })).toThrow();
    expect(() => validateEmailSettings({ daily_cap: 1.5 })).toThrow();
    expect(() => validateEmailSettings({ nope: 1 })).toThrow();
    expect(() => validateEmailSettings({ winback_enabled: 'yes' })).toThrow();
  });
});

describe('unsubscribe token', () => {
  it('round-trips and rejects tampering', () => {
    const token = new URL(unsubUrl(ID)).searchParams.get('token')!;
    expect(verifyUnsubToken(token)).toBe(ID);
    expect(verifyUnsubToken(token.slice(0, -2) + 'xx')).toBeNull();
    expect(verifyUnsubToken(undefined)).toBeNull();
  });
});

describe('content', () => {
  it('escapes job text and carries the unsubscribe link and campaign tags', () => {
    const c = winbackContent(1, [{ id: ID, title: '<b>Eng</b>', company: 'A&B', score: 90 }], 'https://x/u');
    expect(c.html).toContain('&lt;b&gt;Eng');
    expect(c.html).toContain('utm_campaign=winback_1');
    expect(c.html).toContain('https://x/u');
    expect(c.text).toContain('Stop these emails: https://x/u');
  });
  it('welcome lists features and addresses by first name', () => {
    const c = welcomeContent('Asha Rao', 'https://x/u');
    expect(c.html).toContain('Hi Asha');
    expect(c.text).toContain('Autofill on 30+ hiring systems');
  });
});

describe('lifecycle email content', () => {
  const pass = { plan: 'pro' as const, ends: new Date('2026-12-20T00:00:00Z'), paid: false };
  it('welcome with a pass is one email with the pass section', async () => {
    const { welcomeContent, passContent, expiryContent } = await import('../src/saas/mail');
    const w = welcomeContent(null, 'https://x/u', pass);
    expect(w.subject).toContain('Pro pass is active');
    expect(w.html).toContain('active until 20 Dec 2026');
    expect(w.html).toContain('autofill.gif');
    expect(w.text).toMatch(/^CareerAgent\n\nWelcome\./);
    expect(passContent('Ann Lee', pass, 'u').html).toContain('Hi Ann.');
    expect(expiryContent(null, pass, 'u').subject).toContain('ends on 20 Dec 2026');
  });
  it('plus has no Telegram line, pro does', async () => {
    const { passContent } = await import('../src/saas/mail');
    expect(passContent(null, { ...pass, plan: 'plus' }, 'u').html).not.toContain('Telegram');
    expect(passContent(null, pass, 'u').html).toContain('Telegram');
  });
});
