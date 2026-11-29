import { describe, expect, it } from 'vitest';
import {
  cleanDomain,
  extractSignalsFromJob,
  extractWorkableSubdomain,
  findOverclaimedDomains,
  rankDomainCandidates,
  validateDomainMatch,
  type DomainSignalStats,
} from '../src/domainDiscovery';

describe('discover-domains (pure)', () => {
  describe('cleanDomain', () => {
    it('normalizes valid URLs and hostnames to clean domains', () => {
      expect(cleanDomain('https://www.example.com/careers')).toBe('example.com');
      expect(cleanDomain('http://subdomain.company.co.uk/jobs?id=123')).toBe('subdomain.company.co.uk');
      expect(cleanDomain('www.deepgram.com')).toBe('deepgram.com');
      expect(cleanDomain('manna.aero')).toBe('manna.aero');
    });

    it('rejects ATS and aggregator hostnames', () => {
      expect(cleanDomain('https://boards.greenhouse.io/company')).toBeNull();
      expect(cleanDomain('https://jobs.lever.co/company')).toBeNull();
      expect(cleanDomain('https://company.wd108.myworkdayjobs.com/careers')).toBeNull();
      expect(cleanDomain('https://apply.workable.com/company')).toBeNull();
      expect(cleanDomain('https://company.ashbyhq.com')).toBeNull();
      expect(cleanDomain('https://indeed.com/job/123')).toBeNull();
      expect(cleanDomain('https://linkedin.com/jobs')).toBeNull();
    });

    it('rejects free email providers and social networks', () => {
      expect(cleanDomain('gmail.com')).toBeNull();
      expect(cleanDomain('mail.googlemail.com')).toBeNull();
      expect(cleanDomain('yahoo.co.uk')).toBeNull();
      expect(cleanDomain('outlook.com')).toBeNull();
      expect(cleanDomain('proton.me')).toBeNull();
      expect(cleanDomain('twitter.com')).toBeNull();
      expect(cleanDomain('x.com')).toBeNull();
      expect(cleanDomain('github.com')).toBeNull();
      expect(cleanDomain('facebook.com')).toBeNull();
    });

    it('rejects IP literals and invalid formats', () => {
      expect(cleanDomain('192.168.1.1')).toBeNull();
      expect(cleanDomain('10.0.0.1')).toBeNull();
      expect(cleanDomain('notadomain')).toBeNull();
      expect(cleanDomain('')).toBeNull();
      expect(cleanDomain(null)).toBeNull();
    });
  });

  describe('extractSignalsFromJob', () => {
    it('extracts markdown about links, apply emails, and description URLs', () => {
      const job = {
        raw_description: `
          We are building the future at Acme Corp.
          Check our [About Us](https://www.acme.org/about) page to learn more.
          Send your resume to hiring@acme.org or visit https://careers.acme.org for details.
          Follow us on https://twitter.com/acme or apply at https://boards.greenhouse.io/acme.
        `,
        cleaned_description: 'Acme Corp is hiring engineers. Contact: hr@acme.org',
        structured_metadata: {
          company_website: 'https://acme.org',
        },
      };

      const signals = extractSignalsFromJob(job);

      expect(signals.aboutLinks).toContain('acme.org');
      expect(signals.applyEmails).toContain('acme.org');
      expect(signals.metadataUrls).toContain('acme.org');
      expect(signals.descriptionUrls).toContain('acme.org');
      expect(signals.descriptionUrls).toContain('careers.acme.org');

      // Filtered out
      expect(signals.descriptionUrls).not.toContain('twitter.com');
      expect(signals.descriptionUrls).not.toContain('boards.greenhouse.io');
    });

    it('handles null and empty descriptions gracefully', () => {
      const signals = extractSignalsFromJob({
        raw_description: null,
        cleaned_description: null,
        structured_metadata: {},
      });
      expect(signals.aboutLinks).toEqual([]);
      expect(signals.descriptionUrls).toEqual([]);
      expect(signals.applyEmails).toEqual([]);
      expect(signals.metadataUrls).toEqual([]);
    });
  });

  describe('rankDomainCandidates', () => {
    it('ranks about links and email domains with highest weights and confidence', () => {
      const map = new Map<string, DomainSignalStats>([
        ['tool.io', { count: 1, about: 0, email: 0, desc: 1, meta: 0 }],
        ['company.com', { count: 3, about: 1, email: 2, desc: 3, meta: 0 }],
      ]);

      const ranked = rankDomainCandidates(map);
      expect(ranked).not.toBeNull();
      expect(ranked!.domain).toBe('company.com');
      expect(ranked!.source).toBe('discovered:job_about_link');
      expect(ranked!.confidence).toBe('high');
      expect(ranked!.frequency).toBe(3);
    });

    it('assigns medium confidence to frequent description URLs without about links', () => {
      const map = new Map<string, DomainSignalStats>([
        ['company.com', { count: 4, about: 0, email: 0, desc: 4, meta: 0 }],
      ]);

      const ranked = rankDomainCandidates(map);
      expect(ranked).not.toBeNull();
      expect(ranked!.domain).toBe('company.com');
      expect(ranked!.source).toBe('discovered:job_desc');
      expect(ranked!.confidence).toBe('medium');
    });

    it('returns null for empty candidate map', () => {
      expect(rankDomainCandidates(new Map())).toBeNull();
    });
  });

  describe('extractWorkableSubdomain', () => {
    it('extracts account slug from full workable URL', () => {
      expect(extractWorkableSubdomain('https://apply.workable.com/journey-beyond/j/8F1E75E115')).toBe('journey-beyond');
      expect(extractWorkableSubdomain('https://apply.workable.com/manna-1/j/8D976FB08E/')).toBe('manna-1');
    });

    it('returns null for shortlinks or non-workable URLs', () => {
      expect(extractWorkableSubdomain('https://apply.workable.com/j/8F1E75E115')).toBeNull();
      expect(extractWorkableSubdomain('https://jobs.lever.co/company')).toBeNull();
    });
  });

  describe('findOverclaimedDomains', () => {
    it('rejects domains claimed by more than maxOwners companies', () => {
      const pairs = [
        { companyKey: 'c1', domain: 'shared-vendor.com' },
        { companyKey: 'c2', domain: 'shared-vendor.com' },
        { companyKey: 'c3', domain: 'shared-vendor.com' },
        { companyKey: 'c4', domain: 'shared-vendor.com' },
        { companyKey: 'c5', domain: 'exclusive.com' },
        { companyKey: 'c6', domain: 'exclusive.com' },
      ];

      const rejected = findOverclaimedDomains(pairs, 3);
      expect(rejected.has('shared-vendor.com')).toBe(true);
      expect(rejected.has('exclusive.com')).toBe(false);
    });
  });

  describe('validateDomainMatch', () => {
    it('validates matches against title and ogSiteName', () => {
      expect(validateDomainMatch('deepgram', 'deepgram.com', 'Deepgram: Enterprise Voice AI')).toBe(true);
      expect(validateDomainMatch('four principles', 'fourprinciples.com', 'Home', 'Four Principles')).toBe(true);
      expect(validateDomainMatch('neosnetworks', 'neosnetworks.com', 'High capacity business telecoms - Neos Networks')).toBe(true);
    });

    it('rejects mismatched or unrelated sites', () => {
      expect(validateDomainMatch('rwazi', 'extendedforms.io', 'Extended Forms: Timer for Google Forms')).toBe(false);
      expect(validateDomainMatch('amber', 'emojipedia.org', 'Emojipedia: Emoji Meanings')).toBe(false);
      expect(validateDomainMatch('cibc', 'cibc.com', null, null)).toBe(false);
    });
  });

  describe('parseArgs', () => {
    it('defaults to dry-run mode', async () => {
      const { parseArgs } = await import('../scripts/discover-domains');
      const args = parseArgs([]);
      expect(args.dryRun).toBe(true);
      expect(args.write).toBe(false);
      expect(args.concurrency).toBe(4);
      expect(args.rateLimitPerSec).toBe(4);
    });

    it('parses write mode and flags', async () => {
      const { parseArgs } = await import('../scripts/discover-domains');
      const args = parseArgs(['--write', '--limit=50', '--offset=10', '--concurrency=2', '--rate=3', '--skip-validation']);
      expect(args.dryRun).toBe(false);
      expect(args.write).toBe(true);
      expect(args.limit).toBe(50);
      expect(args.offset).toBe(10);
      expect(args.concurrency).toBe(2);
      expect(args.rateLimitPerSec).toBe(3);
      expect(args.skipValidation).toBe(true);
    });
  });
});
