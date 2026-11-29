import { describe, expect, it } from 'vitest';
import {
  candidateMatchesCompany,
  deriveBoardUrl,
  detectAtsProvider,
  extractIconLogos,
  extractImgTagLogos,
  extractJsonLdLogos,
  extractLogosFromHtml,
  extractNextDataLogos,
  extractOgImageLogos,
  isGenericPlatformUrlOrAlt,
  isPhotoOrProfileCandidate,
  PlatformLogoTracker,
  resolveRelativeUrl,
  validateCandidateLogo,
} from '../src/jobPageLogo';

describe('Job Page Logo Extractor', () => {
  describe('detectAtsProvider', () => {
    it('correctly identifies major ATS providers from URL', () => {
      expect(detectAtsProvider('https://jobs.lever.co/weekdayworks/12345')).toBe('lever');
      expect(detectAtsProvider('https://job-boards.greenhouse.io/vml/jobs/101')).toBe('greenhouse');
      expect(detectAtsProvider('https://boards.greenhouse.io/stripe')).toBe('greenhouse');
      expect(detectAtsProvider('https://jobs.ashbyhq.com/Tekion/abc-123')).toBe('ashby');
      expect(detectAtsProvider('https://apply.workable.com/origin/j/1CD27995C7')).toBe('workable');
      expect(detectAtsProvider('https://jobs.smartrecruiters.com/Infojini/101')).toBe('smartrecruiters');
      expect(detectAtsProvider('https://recruiting.paylocity.com/Recruiting/Jobs/Details/465')).toBe('paylocity');
      expect(detectAtsProvider('https://ats.rippling.com/vulcanforms/jobs/xyz')).toBe('rippling');
      expect(detectAtsProvider('https://join.com/companies/lantern/jobs/99')).toBe('join');
      expect(detectAtsProvider('https://clearroute.teamtailor.com/jobs/869')).toBe('teamtailor');
      expect(detectAtsProvider('https://prewave.jobs.personio.de/job/269')).toBe('personio');
      expect(detectAtsProvider('https://hudsonmanpower.recruitee.com/o/commis')).toBe('recruitee');
      expect(detectAtsProvider('https://jci.wd5.myworkdayjobs.com/JCI_Confidential/job/123')).toBe('workday');
      expect(detectAtsProvider('https://prominentedge.bamboohr.com/careers/36')).toBe('bamboohr');
      expect(detectAtsProvider('https://duolingo.breezy.hr/p/63eb053c')).toBe('breezy');
      expect(detectAtsProvider('https://datamaticstechnologies.applytojob.com/apply/xeW')).toBe('jazzhr');
      expect(detectAtsProvider('https://hcfa.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/Amneal/job/1')).toBe('oraclecloud');
    });

    it('returns null for non-ATS domains', () => {
      expect(detectAtsProvider('https://apple.com/careers')).toBeNull();
      expect(detectAtsProvider('https://google.com')).toBeNull();
      expect(detectAtsProvider('invalid-url')).toBeNull();
    });
  });

  describe('deriveBoardUrl', () => {
    it('derives board URLs for Lever, Greenhouse, and Ashby', () => {
      expect(deriveBoardUrl('https://jobs.lever.co/weekdayworks/257578d0-06de', 'lever')).toBe(
        'https://jobs.lever.co/weekdayworks'
      );
      expect(deriveBoardUrl('https://job-boards.greenhouse.io/vml/jobs/8883', 'greenhouse')).toBe(
        'https://job-boards.greenhouse.io/vml'
      );
      expect(deriveBoardUrl('https://jobs.ashbyhq.com/Tekion/dc9355da', 'ashby')).toBe(
        'https://jobs.ashbyhq.com/Tekion'
      );
    });

    it('preserves job URL when board derivation is not applicable', () => {
      const url = 'https://recruiting.paylocity.com/Recruiting/Jobs/Details/4650484';
      expect(deriveBoardUrl(url, 'paylocity')).toBe(url);
    });
  });

  describe('isGenericPlatformUrlOrAlt', () => {
    it('detects and rejects generic platform logos and wordmarks', () => {
      expect(isGenericPlatformUrlOrAlt('/img/lever-logo-refresh.svg', 'Lever logo')).toBe(true);
      expect(isGenericPlatformUrlOrAlt('https://av-www.smartrecruiters.com/sr-logo/1.0.19/winston/apple-touch-icon.png')).toBe(true);
      expect(isGenericPlatformUrlOrAlt('https://assets.cdn.personio.de/build/client/img/brandmark.png')).toBe(true);
      expect(isGenericPlatformUrlOrAlt('https://workable-application-form.s3.amazonaws.com/static/apple-touch-icon-192x192.png')).toBe(true);
      expect(isGenericPlatformUrlOrAlt('https://static-assets.ripplingcdn.com/ui-platform/common/favicon-32x32.png')).toBe(true);
      expect(isGenericPlatformUrlOrAlt('https://cdn.paylocity.com/cdn/branding/favicon.ico')).toBe(true);
      expect(isGenericPlatformUrlOrAlt('https://example.com/logo.png', 'Powered by Greenhouse')).toBe(true);
    });

    it('accepts legitimate company logos', () => {
      expect(isGenericPlatformUrlOrAlt('https://lever-client-logos.s3.us-west-2.amazonaws.com/b9babb10.png', 'Jobgether logo')).toBe(false);
      expect(isGenericPlatformUrlOrAlt('https://s2-recruiting.cdn.greenhouse.io/external_greenhouse_job_boards/logos/401/WPPOpen.png')).toBe(false);
      expect(isGenericPlatformUrlOrAlt('https://app.ashbyhq.com/api/images/org-theme-logo/df54d822.png')).toBe(false);
      expect(isGenericPlatformUrlOrAlt('https://c.smartrecruiters.com/sr-company-logo-prod-aws-dc5/5458/huge')).toBe(false);
      expect(isGenericPlatformUrlOrAlt('https://recruiting.paylocity.com/recruiting/jobs/GetLogoFile?moduleId=36126')).toBe(false);
    });
  });

  describe('resolveRelativeUrl', () => {
    it('resolves relative URLs against base', () => {
      expect(resolveRelativeUrl('/img/logo.png', 'https://example.com/jobs/1')).toBe(
        'https://example.com/img/logo.png'
      );
      expect(resolveRelativeUrl('https://cdn.com/logo.png', 'https://example.com')).toBe(
        'https://cdn.com/logo.png'
      );
      expect(resolveRelativeUrl('data:image/png;base64,123', 'https://example.com')).toBeNull();
    });
  });

  describe('extractJsonLdLogos', () => {
    it('extracts hiringOrganization.logo string and object formats', () => {
      const html1 = `
        <script type="application/ld+json">
        {
          "@context": "https://schema.org",
          "@type": "JobPosting",
          "title": "Software Engineer",
          "hiringOrganization": {
            "@type": "Organization",
            "name": "Acme Corp",
            "logo": "https://cdn.example.com/logos/acme.png"
          }
        }
        </script>
      `;
      const res1 = extractJsonLdLogos(html1, 'https://example.com/job/1');
      expect(res1).toHaveLength(1);
      expect(res1[0].url).toBe('https://cdn.example.com/logos/acme.png');
      expect(res1[0].source).toBe('jsonld');
      expect(res1[0].confidence).toBe('high');

      const html2 = `
        <script type="application/ld+json">
        {
          "@context": "https://schema.org",
          "@type": "JobPosting",
          "hiringOrganization": {
            "name": "Beta Labs",
            "logo": {
              "@type": "ImageObject",
              "url": "https://cdn.example.com/logos/beta.svg"
            }
          }
        }
        </script>
      `;
      const res2 = extractJsonLdLogos(html2, 'https://example.com/job/2');
      expect(res2).toHaveLength(1);
      expect(res2[0].url).toBe('https://cdn.example.com/logos/beta.svg');
    });

    it('extracts Organization.logo in JSON-LD arrays', () => {
      const html = `
        <script type="application/ld+json">
        [
          {
            "@type": "Organization",
            "name": "Gamma Inc",
            "logo": "/assets/gamma-logo.png"
          }
        ]
        </script>
      `;
      const res = extractJsonLdLogos(html, 'https://gamma.com/careers');
      expect(res).toHaveLength(1);
      expect(res[0].url).toBe('https://gamma.com/assets/gamma-logo.png');
    });
  });

  describe('extractNextDataLogos', () => {
    it('extracts logo from Next.js hydration payload (Rippling style)', () => {
      const html = `
        <script id="__NEXT_DATA__" type="application/json">
        {
          "props": {
            "pageProps": {
              "apiData": {
                "logo": {
                  "url": "https://secured-assets.ripplingcdn.com/us1/ats/123/ats_public/logo.png"
                }
              }
            }
          }
        }
        </script>
      `;
      const res = extractNextDataLogos(html, 'https://ats.rippling.com/company/jobs/1');
      expect(res.length).toBeGreaterThan(0);
      expect(res[0].url).toBe('https://secured-assets.ripplingcdn.com/us1/ats/123/ats_public/logo.png');
      expect(res[0].source).toBe('nextdata');
    });
  });

  describe('extractOgImageLogos', () => {
    it('extracts og:image and twitter:image URLs', () => {
      const html = `
        <head>
          <meta property="og:image" content="https://s2-recruiting.cdn.greenhouse.io/external_greenhouse_job_boards/logos/123/logo.png" />
          <meta name="twitter:image" content="https://s2-recruiting.cdn.greenhouse.io/external_greenhouse_job_boards/logos/123/twitter.png" />
        </head>
      `;
      const res = extractOgImageLogos(html, 'https://job-boards.greenhouse.io/test');
      expect(res).toHaveLength(2);
      expect(res[0].url).toContain('external_greenhouse_job_boards/logos');
      expect(res[0].confidence).toBe('high');
    });
  });

  describe('extractImgTagLogos', () => {
    it('extracts header logo images matching logo classes or alt', () => {
      const html = `
        <div class="main-header">
          <img class="header-logo" src="https://lever-client-logos.s3.us-west-2.amazonaws.com/xyz.png" alt="Acme logo" />
          <img class="footer-logo" src="/img/lever-logo-refresh.svg" alt="Lever logo" />
        </div>
      `;
      const res = extractImgTagLogos(html, 'https://jobs.lever.co/acme', 'Acme');
      expect(res).toHaveLength(1);
      expect(res[0].url).toBe('https://lever-client-logos.s3.us-west-2.amazonaws.com/xyz.png');
      expect(res[0].altText).toBe('Acme logo');
      expect(res[0].confidence).toBe('high');
    });
  });

  describe('extractIconLogos', () => {
    it('extracts high-res icons and marks confidence', () => {
      const html = `
        <link rel="icon" sizes="192x192" href="https://d2y4rc9q318ytb.cloudfront.net/accounts/123/192x192/logo.png" />
        <link rel="apple-touch-icon" href="/favicon.png" />
      `;
      const res = extractIconLogos(html, 'https://apply.workable.com/test');
      expect(res).toHaveLength(2);
      expect(res[0].confidence).toBe('medium');
      expect(res[1].confidence).toBe('low');
    });
  });

  describe('extractLogosFromHtml (Full integration)', () => {
    it('ranks JSON-LD above generic open-graph or icons', () => {
      const html = `
        <html>
          <head>
            <title>Senior Developer at Acme | Lever</title>
            <meta property="og:image" content="https://example.com/share.png" />
            <link rel="icon" href="/favicon.ico" />
            <script type="application/ld+json">
            {
              "@type": "JobPosting",
              "hiringOrganization": { "name": "Acme", "logo": "https://cdn.example.com/acme.png" }
            }
            </script>
          </head>
          <body>
            <img class="logo" src="https://lever-client-logos.s3.us-west-2.amazonaws.com/acme-header.png" alt="Acme logo" />
          </body>
        </html>
      `;
      const res = extractLogosFromHtml(html, 'https://jobs.lever.co/acme/123', 'Acme');
      expect(res.pageTitle).toBe('Senior Developer at Acme | Lever');
      expect(res.atsProvider).toBe('lever');
      expect(res.candidates.length).toBeGreaterThan(0);
      expect(res.candidates[0].source).toBe('jsonld');
      expect(res.candidates[0].url).toBe('https://cdn.example.com/acme.png');
    });
  });

  describe('PlatformLogoTracker', () => {
    it('detects repeated logo hashes across 3+ companies as generic platform logos', () => {
      const tracker = new PlatformLogoTracker(3);
      const hashPlatform = 'sha256-generic-lever-wordmark';
      const hashCompany1 = 'sha256-unique-company-a';
      const hashCompany2 = 'sha256-unique-company-b';

      tracker.record(hashCompany1, 'company_a');
      tracker.record(hashCompany2, 'company_b');
      expect(tracker.isGeneric(hashCompany1)).toBe(false);
      expect(tracker.isGeneric(hashCompany2)).toBe(false);

      // Record platform hash across 3 distinct companies
      tracker.record(hashPlatform, 'company_1');
      expect(tracker.isGeneric(hashPlatform)).toBe(false);

      tracker.record(hashPlatform, 'company_2');
      expect(tracker.isGeneric(hashPlatform)).toBe(false);

      tracker.record(hashPlatform, 'company_3');
      expect(tracker.isGeneric(hashPlatform)).toBe(true);

      // Verify that after hitting threshold, it remains generic for future checks
      expect(tracker.isGeneric(hashPlatform)).toBe(true);
      expect(tracker.isGeneric(hashCompany1)).toBe(false);
    });
  });

  describe('candidateMatchesCompany', () => {
    it('matches when altText, URL, or title mentions company name', () => {
      expect(
        candidateMatchesCompany(
          { url: 'https://example.com/logo.png', source: 'headerimg', confidence: 'medium', altText: 'Tekion logo' },
          'Tekion'
        )
      ).toBe(true);

      expect(
        candidateMatchesCompany(
          { url: 'https://cdn.com/tekion-header.png', source: 'headerimg', confidence: 'medium' },
          'Tekion'
        )
      ).toBe(true);

      expect(
        candidateMatchesCompany(
          { url: 'https://example.com/logo.png', source: 'jsonld', confidence: 'high' },
          'Any Company'
        )
      ).toBe(true);

      expect(
        candidateMatchesCompany(
          { url: 'https://example.com/unrelated.png', source: 'headerimg', confidence: 'low', altText: 'Unrelated' },
          'Foobar Company',
          'Page title has no match'
        )
      ).toBe(false);
    });
  });

  describe('Defect Hardening: Rejection Rules for Evaluation Defects (a)-(e)', () => {
    const { PNG } = require('pngjs');

    function createPngBuffer(
      width: number,
      height: number,
      fillFn: (x: number, y: number) => [number, number, number, number]
    ): Buffer {
      const png = new PNG({ width, height });
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const idx = (y * width + x) * 4;
          const [r, g, b, a] = fillFn(x, y);
          png.data[idx] = r;
          png.data[idx + 1] = g;
          png.data[idx + 2] = b;
          png.data[idx + 3] = a;
        }
      }
      return PNG.sync.write(png);
    }

    const validLogoBuffer = createPngBuffer(64, 64, (x, y) =>
      x > 16 && x < 48 && y > 16 && y < 48 ? [20, 60, 220, 255] : [0, 0, 0, 0]
    );

    describe('Defect (a): Blank / near-blank / low-variance images', () => {
      it('rejects all-white image', async () => {
        const whiteBuf = createPngBuffer(64, 64, () => [255, 255, 255, 255]);
        const tracker = new PlatformLogoTracker();
        const res = await validateCandidateLogo(
          { url: 'https://example.com/logo.png', source: 'headerimg', confidence: 'high' },
          whiteBuf,
          'image/png',
          'company_white',
          tracker
        );
        expect(res).not.toBeNull();
        expect(res?.valid).toBe(false);
        expect(res?.rejectionReason).toBe('BLANK_ALL_WHITE');
      });

      it('rejects fully transparent image', async () => {
        const transBuf = createPngBuffer(64, 64, () => [0, 0, 0, 0]);
        const tracker = new PlatformLogoTracker();
        const res = await validateCandidateLogo(
          { url: 'https://example.com/logo.png', source: 'headerimg', confidence: 'high' },
          transBuf,
          'image/png',
          'company_trans',
          tracker
        );
        expect(res?.valid).toBe(false);
        expect(res?.rejectionReason).toBe('BLANK_TRANSPARENT');
      });

      it('rejects monochromatic low-variance image', async () => {
        const solidBuf = createPngBuffer(64, 64, () => [128, 128, 128, 255]);
        const tracker = new PlatformLogoTracker();
        const res = await validateCandidateLogo(
          { url: 'https://example.com/logo.png', source: 'headerimg', confidence: 'high' },
          solidBuf,
          'image/png',
          'company_solid',
          tracker
        );
        expect(res?.valid).toBe(false);
        expect(res?.rejectionReason).toBe('LOW_VARIANCE');
      });

      it('accepts high-contrast valid logo', async () => {
        const tracker = new PlatformLogoTracker();
        const res = await validateCandidateLogo(
          { url: 'https://example.com/logo.png', source: 'headerimg', confidence: 'high' },
          validLogoBuffer,
          'image/png',
          'company_valid',
          tracker
        );
        expect(res?.valid).toBe(true);
        expect(res?.rejectionReason).toBeUndefined();
      });
    });

    describe("Defect (b): 'WE\\'RE HIRING' recruiting banners", () => {
      it('rejects recruiting banner from alt text', async () => {
        const tracker = new PlatformLogoTracker();
        const res = await validateCandidateLogo(
          { url: 'https://example.com/graphic.png', source: 'headerimg', confidence: 'high', altText: "We're hiring!" },
          validLogoBuffer,
          'image/png',
          'acme_corp',
          tracker
        );
        expect(res?.valid).toBe(false);
        expect(res?.rejectionReason).toBe('RECRUITING_OR_BANNER_TEXT');
      });

      it('rejects recruiting banner from filename/URL', async () => {
        const tracker = new PlatformLogoTracker();
        const res = await validateCandidateLogo(
          { url: 'https://example.com/assets/now-hiring-banner.png', source: 'headerimg', confidence: 'high' },
          validLogoBuffer,
          'image/png',
          'acme_corp',
          tracker
        );
        expect(res?.valid).toBe(false);
        expect(res?.rejectionReason).toBe('RECRUITING_OR_BANNER_TEXT');
      });

      it('rejects BambooHR social share image generator URL', async () => {
        const tracker = new PlatformLogoTracker();
        const res = await validateCandidateLogo(
          { url: 'https://company.bamboohr.com/jobs/share_image/48', source: 'headerimg', confidence: 'medium' },
          validLogoBuffer,
          'image/png',
          'acme_corp',
          tracker
        );
        expect(res?.valid).toBe(false);
        expect(['RECRUITING_OR_BANNER_TEXT', 'GENERIC_PLATFORM_LOGO']).toContain(res?.rejectionReason);
      });
    });

    describe("Defect (c): 'Join Apple.'-style hero banners & og:image 1200x630 with no logo token", () => {
      it('rejects 1200x630 og:image without logo token', async () => {
        const heroBuf = createPngBuffer(1200, 630, (x, y) =>
          x > 400 && x < 800 && y > 200 && y < 400 ? [200, 50, 50, 255] : [20, 20, 20, 255]
        );
        const tracker = new PlatformLogoTracker();
        const res = await validateCandidateLogo(
          { url: 'https://example.com/share-card.jpg', source: 'ogimage', confidence: 'medium', altText: 'Join Apple.' },
          heroBuf,
          'image/png',
          'apple',
          tracker
        );
        expect(res?.valid).toBe(false);
        expect(['OG_HERO_NO_LOGO_TOKEN', 'RECRUITING_OR_BANNER_TEXT']).toContain(res?.rejectionReason);
      });

      it('rejects extreme aspect ratio (> 6:1) banners', async () => {
        const bannerBuf = createPngBuffer(600, 60, () => [50, 100, 150, 255]);
        const tracker = new PlatformLogoTracker();
        const res = await validateCandidateLogo(
          { url: 'https://example.com/top-strip.png', source: 'headerimg', confidence: 'medium' },
          bannerBuf,
          'image/png',
          'wide_banner_corp',
          tracker
        );
        expect(res?.valid).toBe(false);
        expect(res?.rejectionReason).toBe('EXTREME_ASPECT_RATIO');
      });

      it('prefers JSON-LD / header logo over og:image when both exist in HTML', () => {
        const html = `
          <html>
            <head>
              <meta property="og:image" content="https://example.com/join-apple-hero-1200x630.png" />
              <script type="application/ld+json">
              {
                "@type": "JobPosting",
                "hiringOrganization": { "name": "Apple", "logo": "https://example.com/apple-logo.png" }
              }
              </script>
            </head>
            <body>
              <img class="header-logo" src="https://example.com/header-logo.png" alt="Apple logo" />
            </body>
          </html>
        `;
        const result = extractLogosFromHtml(html, 'https://jobs.apple.com/en-us/details/101', 'Apple');
        expect(result.candidates.length).toBeGreaterThanOrEqual(2);
        // JSON-LD is 1st
        expect(result.candidates[0].source).toBe('jsonld');
        expect(result.candidates[0].url).toBe('https://example.com/apple-logo.png');
        // Header <img> is 2nd (before og:image)
        expect(result.candidates[1].source).toBe('headerimg');
        expect(result.candidates[1].url).toBe('https://example.com/header-logo.png');
      });
    });

    describe('Defect (d): Heavily pixelated upscaled low-res image and short side < 48px', () => {
      it('rejects image with short side under 48px', async () => {
        const tinyBuf = createPngBuffer(32, 32, () => [100, 150, 200, 255]);
        const tracker = new PlatformLogoTracker();
        const res = await validateCandidateLogo(
          { url: 'https://example.com/favicon-32.png', source: 'icon', confidence: 'low' },
          tinyBuf,
          'image/png',
          'tiny_corp',
          tracker,
          48
        );
        expect(res?.valid).toBe(false);
        expect(res?.rejectionReason).toBe('SHORT_SIDE_UNDER_48');
      });

      it('rejects visibly upscaled 16x16 icon upscaled 4x to 64x64', async () => {
        // Create 16x16 source and upscale 4x to 64x64 via pixel doubling
        const upscaledBuf = createPngBuffer(64, 64, (x, y) => {
          const srcX = Math.floor(x / 4);
          const srcY = Math.floor(y / 4);
          const isMark = srcX >= 4 && srcX <= 11 && srcY >= 4 && srcY <= 11;
          return isMark ? [10, 80, 200, 255] : [0, 0, 0, 0];
        });

        const tracker = new PlatformLogoTracker();
        const res = await validateCandidateLogo(
          { url: 'https://example.com/upscaled-icon.png', source: 'headerimg', confidence: 'medium' },
          upscaledBuf,
          'image/png',
          'upscaled_corp',
          tracker
        );
        expect(res?.valid).toBe(false);
        expect(res?.rejectionReason).toBe('VISIBLY_UPSCALED');
      });
    });

    describe('Defect (e): Generic light-blue cloud icon and repeated ATS default logo hash', () => {
      it('identifies and rejects Oracle Cloud platform siteFavicon URL', () => {
        const oracleCloudUrl =
          'https://ecwl.fa.us2.oraclecloud.com/hcmRestApi/CandidateExperience/siteFavicon/favicon-144x144.png?siteNumber=CX&size=144x144';
        expect(isGenericPlatformUrlOrAlt(oracleCloudUrl)).toBe(true);
      });

      it('rejects logo hash when it repeats on 2+ companies of the same ATS', async () => {
        const tracker = new PlatformLogoTracker(3, 2);
        const testBuf = createPngBuffer(64, 64, (x, y) =>
          x > 10 && x < 50 && y > 10 && y < 50 ? [80, 140, 220, 255] : [240, 240, 240, 255]
        );

        // Company 1 on Greenhouse produces hash
        const res1 = await validateCandidateLogo(
          { url: 'https://job-boards.greenhouse.io/co1/logo.png', source: 'headerimg', confidence: 'high' },
          testBuf,
          'image/png',
          'greenhouse_co_1',
          tracker,
          48,
          'greenhouse'
        );
        expect(res1?.valid).toBe(true);

        // Company 2 on the SAME ATS (Greenhouse) produces the EXACT same hash
        const res2 = await validateCandidateLogo(
          { url: 'https://job-boards.greenhouse.io/co2/logo.png', source: 'headerimg', confidence: 'high' },
          testBuf,
          'image/png',
          'greenhouse_co_2',
          tracker,
          48,
          'greenhouse'
        );
        expect(res2?.valid).toBe(false);
        expect(res2?.rejectionReason).toBe('REPEATED_ATS_HASH');
      });
    });

    describe('Defect (f): White-on-transparent logos (unusable on light cards)', () => {
      it('rejects white-on-transparent wordmark (e.g. Mercy)', async () => {
        // Transparent PNG with pure white text / mark
        const whiteOnTransBuf = createPngBuffer(80, 80, (x, y) => {
          const isLetter = x > 20 && x < 60 && y > 30 && y < 50;
          return isLetter ? [255, 255, 255, 255] : [0, 0, 0, 0];
        });
        const tracker = new PlatformLogoTracker();
        const res = await validateCandidateLogo(
          { url: 'https://example.com/mercy-white.png', source: 'headerimg', confidence: 'high' },
          whiteOnTransBuf,
          'image/png',
          'mercy',
          tracker,
          64
        );
        expect(res?.valid).toBe(false);
        expect(res?.rejectionReason).toBe('WHITE_ON_TRANSPARENT');
      });

      it('accepts colored / dark logo on transparent background', async () => {
        // Transparent PNG with dark navy/blue logo mark
        const darkOnTransBuf = createPngBuffer(80, 80, (x, y) => {
          const isMark = x > 15 && x < 65 && y > 20 && y < 60;
          return isMark ? [10, 40, 120, 255] : [0, 0, 0, 0];
        });
        const tracker = new PlatformLogoTracker();
        const res = await validateCandidateLogo(
          { url: 'https://example.com/dark-logo.png', source: 'headerimg', confidence: 'high' },
          darkOnTransBuf,
          'image/png',
          'blue_corp',
          tracker,
          64
        );
        expect(res?.valid).toBe(true);
        expect(res?.rejectionReason).toBeUndefined();
      });
    });

    describe('Defect (g): Portrait photo & profile / recruiter image rejection', () => {
      it('rejects recruiter avatar photo URL and Teamtailor square_226', () => {
        expect(
          isPhotoOrProfileCandidate(
            'https://images.teamtailor-cdn.com/images/s3/teamtailor-production/square_226-v4/image_uploads/avatar.png'
          )
        ).toBe(true);
        expect(
          isPhotoOrProfileCandidate('https://company.com/assets/headshot_recruiter.jpg')
        ).toBe(true);
        expect(
          isPhotoOrProfileCandidate('https://company.com/assets/profile_photo.png')
        ).toBe(true);
        expect(
          isPhotoOrProfileCandidate('https://company.com/assets/company-logo.png')
        ).toBe(false);
      });

      it('rejects candidate with avatar/headshot in URL or alt via validateCandidateLogo', async () => {
        const tracker = new PlatformLogoTracker();
        const res = await validateCandidateLogo(
          {
            url: 'https://images.teamtailor-cdn.com/images/s3/teamtailor-production/square_226-v4/image_uploads/2ebab1ab/original.png',
            source: 'headerimg',
            confidence: 'high',
          },
          validLogoBuffer,
          'image/png',
          'anicura group',
          tracker,
          64
        );
        expect(res?.valid).toBe(false);
        expect(res?.rejectionReason).toBe('PHOTO_OR_PROFILE');
      });

      it('rejects portrait photo with skin tone dominance and high color variation', async () => {
        // 4:5 portrait ratio (64x80) with human skin tones
        const portraitBuf = createPngBuffer(64, 80, (x, y) => {
          const varR = 210 + ((x * 7 + y * 13) % 35);
          const varG = 150 + ((x * 5 + y * 11) % 30);
          const varB = 120 + ((x * 3 + y * 9) % 25);
          return [varR, varG, varB, 255];
        });
        const tracker = new PlatformLogoTracker();
        const res = await validateCandidateLogo(
          { url: 'https://example.com/recruiter-portrait.png', source: 'ogimage', confidence: 'medium' },
          portraitBuf,
          'image/png',
          'recruiter_corp',
          tracker,
          64
        );
        expect(res?.valid).toBe(false);
        expect(res?.rejectionReason).toBe('PHOTO_OR_PROFILE');
      });
    });

    describe('Defect (h): Tiny crests under 64px & mostly empty tiles', () => {
      it('rejects tiny crest / icon with short side < 64px', async () => {
        const tiny60 = createPngBuffer(60, 60, () => [20, 80, 180, 255]);
        const tracker = new PlatformLogoTracker();
        const res = await validateCandidateLogo(
          { url: 'https://example.com/crest-60.png', source: 'headerimg', confidence: 'medium' },
          tiny60,
          'image/png',
          'tiny_crest_corp',
          tracker,
          64
        );
        expect(res?.valid).toBe(false);
        expect(res?.rejectionReason).toBe('TINY_CREST_UNDER_64');
      });

      it('rejects mostly empty canvas (< 4% visible pixels)', async () => {
        // 100x100 canvas with only a 3x3 dot (9 pixels out of 10,000 = 0.09%)
        const mostlyEmptyBuf = createPngBuffer(100, 100, (x, y) => {
          return x >= 48 && x <= 50 && y >= 48 && y <= 50 ? [20, 20, 20, 255] : [0, 0, 0, 0];
        });
        const tracker = new PlatformLogoTracker();
        const res = await validateCandidateLogo(
          { url: 'https://example.com/mostly-empty.png', source: 'headerimg', confidence: 'medium' },
          mostlyEmptyBuf,
          'image/png',
          'empty_corp',
          tracker,
          64
        );
        expect(res?.valid).toBe(false);
        expect(['MOSTLY_EMPTY', 'BLANK_TRANSPARENT']).toContain(res?.rejectionReason);
      });
    });
  });
});
