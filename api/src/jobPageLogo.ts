import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { PNG } from 'pngjs';
import jpeg from 'jpeg-js';
import {
  cleanCompanyForMatching,
  decodeHtmlEntities,
  getImageDimensions,
  isValidImage,
  looselyMatchesCompany,
  processImageBytes,
  safeFetchUrl,
  type FetchLogoOptions,
} from './logos';

export type LogoRejectionReason =
  | 'INVALID_IMAGE'
  | 'SHORT_SIDE_UNDER_48'
  | 'TINY_CREST_UNDER_64'
  | 'EXTREME_ASPECT_RATIO'
  | 'OG_HERO_NO_LOGO_TOKEN'
  | 'RECRUITING_OR_BANNER_TEXT'
  | 'BLANK_TRANSPARENT'
  | 'BLANK_ALL_WHITE'
  | 'WHITE_ON_TRANSPARENT'
  | 'MOSTLY_EMPTY'
  | 'PHOTO_OR_PROFILE'
  | 'LOW_VARIANCE'
  | 'VISIBLY_UPSCALED'
  | 'GENERIC_PLATFORM_LOGO'
  | 'REPEATED_ATS_HASH'
  | 'REPEATED_GLOBAL_HASH';

export interface ExtractedLogoCandidate {
  url: string;
  source: 'jsonld' | 'nextdata' | 'ogimage' | 'headerimg' | 'icon' | 'playwright';
  confidence: 'high' | 'medium' | 'low';
  altText?: string;
  rawTag?: string;
}

export interface JobPageExtractionResult {
  candidates: ExtractedLogoCandidate[];
  pageTitle?: string;
  atsProvider?: string | null;
  method: 'static' | 'playwright';
}

export interface ValidatedLogoResult {
  valid: boolean;
  url: string;
  source: string;
  contentType: string;
  bytes: Buffer;
  width: number;
  height: number;
  hash: string;
  rejectionReason?: LogoRejectionReason;
}

/**
 * Known ATS platform patterns where generic icons / wordmarks are hosted.
 * Any candidate URL matching these is rejected as a generic platform logo.
 */
export const GENERIC_PLATFORM_URL_PATTERNS: RegExp[] = [
  /lever-logo(?:-refresh)?\.(?:svg|png)/i,
  /\/img\/lever-logo/i,
  /winston\/(?:apple-touch-icon|favicon)/i,
  /\/sr-logo\//i,
  /assets\.cdn\.personio\.de\/build\/client\/img\/brandmark/i,
  /workable-application-form\.s3\.amazonaws\.com\/static\/(?:apple-touch-icon|favicon)/i,
  /static-assets\.ripplingcdn\.com\/ui-platform\/common\/favicon/i,
  /cdn\.paylocity\.com\/cdn\/branding\/favicon/i,
  /\/img\/v1\.1\/favicons\//i,
  /\/img\/v1\.1\/logos\/jazzhr-logo/i,
  /jazzhr-logo/i,
  /share_a_job-icon/i,
  /jazz\.co\/img/i,
  /resumator-logo/i,
  /assets-cdn\.breezy\.hr/i,
  /breezy-logo/i,
  /bamboohr-logo/i,
  /bamboohr\.com\/.*favicon/i,
  /cdn\.ashbyprd\.com\/cdn_assets\/.*\/favicon/i,
  /cdn\.ashbyprd\.com\/cdn_assets\/.*\/apple-touch-icon/i,
  /cdn\.join\.com\/job-ad-app\/static\/images\/favicon/i,
  /assets\.greenhouse\.io\/.*favicon/i,
  /boards\.greenhouse\.io\/assets\/.*logo/i,
  /greenhouse-logo/i,
  /teamtailor-logo/i,
  /recruitee-logo/i,
  /workday-logo/i,
  /default-logo/i,
  /placeholder-logo/i,
  /no-logo/i,
  /empty-logo/i,
  /blank-logo/i,
  /dummy-logo/i,
  /myworkdayjobs\.com\/assets\/default/i,
  /recruiting\.paylocity\.com\/recruiting\/Content\/Images\/default/i,
  /siteFavicon/i,
  /CandidateExperience\/siteFavicon/i,
  /hcmRestApi\/CandidateExperience/i,
  /assets\.cdn\.personio\.de\/rebrand\/favicon/i,
  /static\.vscdn\.net\/images\/cropped-eightfold_logo_icon/i,
  /eightfold_logo_icon/i,
  /\/jobs\/share_image\//i,
  /\/social_icons\//i,
  /\/share-card\//i,
  /\/social-share\//i,
  /linkedin(?:[-_.]logo|[-_.]icon|\.com)/i,
  /facebook(?:[-_.]logo|[-_.]icon|\.com)/i,
  /twitter(?:[-_.]logo|[-_.]icon|\.com)/i,
  /indeed(?:[-_.]logo|[-_.]icon|\.com)/i,
  /glassdoor(?:[-_.]logo|[-_.]icon|\.com)/i,
  /(?:generic|referral)[-_ ]job[-_ ]?board/i,
  /(?:^|[-_./?=&])job[-_ ]?board[-_.](?:logo|icon|png|jpg|svg)/i,
];

/**
 * Generic platform alt-text patterns that describe the ATS rather than the company.
 */
export const GENERIC_PLATFORM_ALT_PATTERNS: RegExp[] = [
  /\blever logo\b/i,
  /\bgreenhouse logo\b/i,
  /\bworkable logo\b/i,
  /\bsmartrecruiters logo\b/i,
  /\bpersonio logo\b/i,
  /\brippling logo\b/i,
  /\bpaylocity logo\b/i,
  /\bteamtailor logo\b/i,
  /\bpowered by\b/i,
  /\bjob board\b/i,
  /\bats logo\b/i,
  /\boracle cloud\b/i,
  /\beightfold\b/i,
  /\blinkedin\b/i,
  /\bfacebook\b/i,
  /\btwitter\b/i,
  /\bindeed\b/i,
  /\bglassdoor\b/i,
];

/**
 * Recruiting banner patterns in URL, filename, or alt text.
 * Rejects: hiring, join us, we-are, banner, hero, share, default, placeholder, og-default.
 */
export const RECRUITING_BANNER_URL_PATTERNS: RegExp[] = [
  /(?:^|[-_./?=&])(?:we[-_ ]?are[-_ ]?)?hiring(?:$|[-_./?=&])/i,
  /(?:^|[-_./?=&])now[-_ ]?hiring(?:$|[-_./?=&])/i,
  /(?:^|[-_./?=&])join[-_ ]?us(?:$|[-_./?=&])/i,
  /(?:^|[-_./?=&])join[-_ ]?our[-_ ]?team(?:$|[-_./?=&])/i,
  /(?:^|[-_./?=&])we[-_ ]?are(?:$|[-_./?=&])/i,
  /(?:^|[-_./?=&])banner(?:$|[-_./?=&])/i,
  /(?:^|[-_./?=&])hero(?:$|[-_./?=&])/i,
  /(?:^|[-_./?=&])share(?:[-_ ]?image|[-_ ]?card|[-_ ]?a[-_ ]?job)?(?:$|[-_./?=&])/i,
  /(?:^|[-_./?=&])placeholder(?:$|[-_./?=&])/i,
  /(?:^|[-_./?=&])og[-_ ]?default(?:$|[-_./?=&])/i,
  /(?:^|[-_./?=&])default[-_.](?:logo|image|avatar|header|png|jpg|svg)(?:$|[-_./?=&])/i,
];

export const RECRUITING_BANNER_ALT_PATTERNS: RegExp[] = [
  /\bwe(?:'|’)?re hiring\b/i,
  /\bnow hiring\b/i,
  /\bjoin (?:us|our team)\b/i,
  /\bwe are hiring\b/i,
  /\brecruiting banner\b/i,
  /\bcareers? banner\b/i,
  /\bhero (?:image|banner)\b/i,
  /\bshare (?:image|card)\b/i,
  /\bplaceholder\b/i,
  /\bog[-_ ]?default\b/i,
];

export function isRecruitingOrBannerCandidate(
  url: string,
  altText?: string,
  companyName?: string
): boolean {
  const normCompany = (companyName || '').toLowerCase();
  const companyHas = (token: string) => normCompany.includes(token);

  if (altText) {
    for (const pat of RECRUITING_BANNER_ALT_PATTERNS) {
      if (pat.test(altText)) return true;
    }
  }

  try {
    const parsed = new URL(url);
    const target = `${parsed.pathname} ${parsed.search}`.toLowerCase();

    if (!companyHas('hiring') && (/(?:^|[-_./?=&])hiring(?:$|[-_./?=&])/i.test(target) || /we[-_ ]?are[-_ ]?hiring/i.test(target))) {
      return true;
    }
    if (!companyHas('join') && (/(?:^|[-_./?=&])join[-_ ]?us(?:$|[-_./?=&])/i.test(target) || /join[-_ ]our[-_ ]team/i.test(target))) {
      return true;
    }
    if (!companyHas('we-are') && !companyHas('weare') && /(?:^|[-_./?=&])we[-_ ]?are(?:$|[-_./?=&])/i.test(target)) {
      return true;
    }
    if (!companyHas('banner') && /(?:^|[-_./?=&])banner(?:$|[-_./?=&])/i.test(target)) {
      return true;
    }
    if (!companyHas('hero') && /(?:^|[-_./?=&])hero(?:$|[-_./?=&])/i.test(target)) {
      return true;
    }
    if (!companyHas('share') && (/(?:^|[-_./?=&])share(?:[-_ ]?image|[-_ ]?card|[-_ ]?a[-_ ]?job)?(?:$|[-_./?=&])/i.test(target) || /\/jobs\/share_image\//i.test(target))) {
      return true;
    }
    if (!companyHas('placeholder') && /(?:^|[-_./?=&])placeholder(?:$|[-_./?=&])/i.test(target)) {
      return true;
    }
    if (/(?:^|[-_./?=&])og[-_ ]?default(?:$|[-_./?=&])/i.test(target)) {
      return true;
    }
    if (!companyHas('default') && /(?:^|[-_./?=&])default[-_.](?:logo|image|avatar|header|png|jpg|svg)(?:$|[-_./?=&])/i.test(target)) {
      return true;
    }
  } catch {
    const target = url.toLowerCase();
    for (const pat of RECRUITING_BANNER_URL_PATTERNS) {
      if (pat.test(target)) return true;
    }
  }

  return false;
}

/**
 * Detects whether an image candidate is a profile/headshot photo or employee picture:
 * - URL path / search tokens like avatar, headshot, recruiter, square_226-v4, profile
 * - Alt text matching headshot, profile photo, recruiter photo, team member
 */
export function isPhotoOrProfileCandidate(
  url: string,
  altText?: string,
  companyName?: string
): boolean {
  const normCompany = (companyName || '').toLowerCase();
  const companyHas = (token: string) => normCompany.includes(token);

  if (altText) {
    if (
      /(?:profile\s*(?:photo|picture|image)|headshot|recruiter\s*(?:photo|image)|team\s*member|our\s*people|author\s*photo)/i.test(
        altText
      )
    ) {
      return true;
    }
  }

  try {
    const parsed = new URL(url);
    const target = `${parsed.pathname} ${parsed.search}`.toLowerCase();

    // Check path tokens:
    // Teamtailor avatar photo uploads
    if (/square_226/i.test(target)) {
      return true;
    }
    if (!companyHas('avatar') && /(?:^|[-_./?=&])avatars?(?:$|[-_./?=&])/i.test(target)) {
      return true;
    }
    if (!companyHas('headshot') && /(?:^|[-_./?=&])headshots?(?:$|[-_./?=&])/i.test(target)) {
      return true;
    }
    if (!companyHas('recruiter') && /(?:^|[-_./?=&])recruiters?(?:$|[-_./?=&])/i.test(target)) {
      return true;
    }
    if (!companyHas('profile') && /(?:^|[-_./?=&])profile[-_ ]*(?:photo|picture|image|pic)?(?:$|[-_./?=&])/i.test(target)) {
      return true;
    }
  } catch {}

  return false;
}


/**
 * Detects known ATS provider from URL hostname or pathname.
 */
export function detectAtsProvider(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname.toLowerCase();

    if (host.includes('greenhouse.io')) return 'greenhouse';
    if (host.includes('lever.co')) return 'lever';
    if (host.includes('ashbyhq.com')) return 'ashby';
    if (host.includes('workable.com')) return 'workable';
    if (host.includes('smartrecruiters.com')) return 'smartrecruiters';
    if (host.includes('paylocity.com')) return 'paylocity';
    if (host.includes('rippling.com') || host.includes('ripplingcdn.com')) return 'rippling';
    if (host.includes('join.com')) return 'join';
    if (host.includes('teamtailor.com')) return 'teamtailor';
    if (host.includes('personio.de') || host.includes('personio.com')) return 'personio';
    if (host.includes('recruitee.com')) return 'recruitee';
    if (host.includes('myworkdayjobs.com') || host.includes('workday.com')) return 'workday';
    if (host.includes('bamboohr.com')) return 'bamboohr';
    if (host.includes('breezy.hr')) return 'breezy';
    if (host.includes('applytojob.com') || host.includes('jazzhr.com')) return 'jazzhr';
    if (host.includes('oraclecloud.com') || host.includes('taleo.net')) return 'oraclecloud';
    if (host.includes('successfactors.com') || host.includes('successfactors.eu')) return 'successfactors';
    if (host.includes('keka.com')) return 'keka';
    if (host.includes('darwinbox.in')) return 'darwinbox';
    if (host.includes('eightfold.ai')) return 'eightfold';
    if (host.includes('phenom.com') || host.includes('phenompeople.com')) return 'phenom';

    // Secondary check on path
    if (path.includes('/jobs.lever.co/')) return 'lever';
    if (path.includes('/greenhouse.io/')) return 'greenhouse';

    return null;
  } catch {
    return null;
  }
}

/**
 * Derives a board/root page URL from a job posting URL if applicable.
 */
export function deriveBoardUrl(jobUrl: string, atsProvider?: string | null): string {
  try {
    const parsed = new URL(jobUrl);
    const provider = atsProvider || detectAtsProvider(jobUrl);

    if (provider === 'lever') {
      // https://jobs.lever.co/{company}/{jobId} -> https://jobs.lever.co/{company}
      const parts = parsed.pathname.split('/').filter(Boolean);
      if (parts.length >= 1 && parsed.hostname === 'jobs.lever.co') {
        return `https://jobs.lever.co/${parts[0]}`;
      }
    }

    if (provider === 'greenhouse') {
      // https://job-boards.greenhouse.io/{company}/jobs/{id} -> https://job-boards.greenhouse.io/{company}
      // https://boards.greenhouse.io/{company}/jobs/{id} -> https://boards.greenhouse.io/{company}
      const parts = parsed.pathname.split('/').filter(Boolean);
      if (parts.length >= 2 && parts[1] === 'jobs') {
        return `${parsed.origin}/${parts[0]}`;
      }
    }

    if (provider === 'ashby') {
      // https://jobs.ashbyhq.com/{company}/{jobId} -> https://jobs.ashbyhq.com/{company}
      const parts = parsed.pathname.split('/').filter(Boolean);
      if (parts.length >= 1 && parsed.hostname === 'jobs.ashbyhq.com') {
        return `https://jobs.ashbyhq.com/${parts[0]}`;
      }
    }

    return jobUrl;
  } catch {
    return jobUrl;
  }
}

/**
 * Checks if a candidate URL or alt text represents an obvious generic platform/ATS logo.
 */
export function isGenericPlatformUrlOrAlt(url: string, altText?: string): boolean {
  for (const pattern of GENERIC_PLATFORM_URL_PATTERNS) {
    if (pattern.test(url)) return true;
  }
  if (altText) {
    for (const pattern of GENERIC_PLATFORM_ALT_PATTERNS) {
      if (pattern.test(altText)) return true;
    }
  }
  return false;
}

/**
 * Resolves a potentially relative URL against a base URL.
 */
export function resolveRelativeUrl(rawUrl: string, baseUrl: string): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (trimmed.startsWith('data:')) return null;
  try {
    return new URL(trimmed, baseUrl).toString();
  } catch {
    return null;
  }
}

/**
 * Parses Schema.org JobPosting or Organization JSON-LD scripts to extract logo URLs.
 */
export function extractJsonLdLogos(html: string, baseUrl: string): ExtractedLogoCandidate[] {
  const candidates: ExtractedLogoCandidate[] = [];
  const regex = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(html)) !== null) {
    try {
      const content = match[1].trim();
      if (!content) continue;
      const data = JSON.parse(content);
      const items = Array.isArray(data) ? data : [data];

      for (const item of items) {
        if (!item || typeof item !== 'object') continue;

        // 1. hiringOrganization.logo
        const hiringOrg = item.hiringOrganization;
        if (hiringOrg && typeof hiringOrg === 'object') {
          const logo = hiringOrg.logo;
          let logoUrl: string | undefined;
          if (typeof logo === 'string') logoUrl = logo;
          else if (logo && typeof logo === 'object' && typeof logo.url === 'string') logoUrl = logo.url;

          if (logoUrl) {
            const resolved = resolveRelativeUrl(decodeHtmlEntities(logoUrl), baseUrl);
            if (resolved && !isGenericPlatformUrlOrAlt(resolved)) {
              candidates.push({
                url: resolved,
                source: 'jsonld',
                confidence: 'high',
                altText: hiringOrg.name || item.title,
              });
            }
          }
        }

        // 2. Organization.logo
        if (item['@type'] === 'Organization' && item.logo) {
          let logoUrl: string | undefined;
          if (typeof item.logo === 'string') logoUrl = item.logo;
          else if (typeof item.logo === 'object' && typeof item.logo.url === 'string') logoUrl = item.logo.url;

          if (logoUrl) {
            const resolved = resolveRelativeUrl(decodeHtmlEntities(logoUrl), baseUrl);
            if (resolved && !isGenericPlatformUrlOrAlt(resolved)) {
              candidates.push({
                url: resolved,
                source: 'jsonld',
                confidence: 'high',
                altText: item.name,
              });
            }
          }
        }
      }
    } catch {
      // Invalid JSON-LD block, ignore
    }
  }

  return candidates;
}

/**
 * Parses Next.js __NEXT_DATA__ or embedded hydration JSON to extract logos.
 */
export function extractNextDataLogos(html: string, baseUrl: string): ExtractedLogoCandidate[] {
  const candidates: ExtractedLogoCandidate[] = [];
  const nextMatch = html.match(/<script[^>]+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!nextMatch) return candidates;

  try {
    const data = JSON.parse(nextMatch[1]);
    const jsonStr = JSON.stringify(data);

    // Common patterns in Rippling and other Next.js ATS pages:
    // "logo":{"url":"https://secured-assets.ripplingcdn.com/..."}
    // "logoUrl":"https://..."
    const logoUrlMatches = jsonStr.match(/"(?:logo|logoUrl|companyLogo)":\s*(?:\{[^}]*"url":\s*"([^"]+)"|"([^"]+)")/g);
    if (logoUrlMatches) {
      for (const m of logoUrlMatches) {
        const u = m.match(/"https?:\/\/[^"\\]+/);
        if (u) {
          const rawUrl = u[0].replace(/^"/, '').replace(/\\u0026/g, '&');
          const resolved = resolveRelativeUrl(rawUrl, baseUrl);
          if (resolved && !isGenericPlatformUrlOrAlt(resolved)) {
            candidates.push({
              url: resolved,
              source: 'nextdata',
              confidence: 'high',
            });
          }
        }
      }
    }

    // Direct search for rippling secured-assets
    const ripplingAssetMatches = jsonStr.match(/https:\\\/\\\/secured-assets\.ripplingcdn\.com[^"]+/g);
    if (ripplingAssetMatches) {
      for (const m of ripplingAssetMatches) {
        const clean = m.replace(/\\\//g, '/').replace(/\\u0026/g, '&');
        const resolved = resolveRelativeUrl(clean, baseUrl);
        if (resolved && !isGenericPlatformUrlOrAlt(resolved)) {
          candidates.push({
            url: resolved,
            source: 'nextdata',
            confidence: 'high',
          });
        }
      }
    }
  } catch {
    // Non-fatal JSON parse error
  }

  return candidates;
}

/**
 * Extracts OpenGraph image (<meta property="og:image" content="...">) from HTML.
 */
export function extractOgImageLogos(html: string, baseUrl: string): ExtractedLogoCandidate[] {
  const candidates: ExtractedLogoCandidate[] = [];
  const regex = /<meta[^>]+(?:property|name)=["'](?:og:image|twitter:image)["'][^>]+content=["']([^"']+)["']/gi;
  const revRegex = /<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:og:image|twitter:image)["']/gi;

  const matches: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = regex.exec(html)) !== null) matches.push(m[1]);
  while ((m = revRegex.exec(html)) !== null) matches.push(m[1]);

  for (const rawUrl of matches) {
    const resolved = resolveRelativeUrl(decodeHtmlEntities(rawUrl), baseUrl);
    if (!resolved || isGenericPlatformUrlOrAlt(resolved)) continue;

    // High confidence if it points to known company-specific logo paths
    const isKnownCompanyLogoPath =
      resolved.includes('external_greenhouse_job_boards/logos') ||
      resolved.includes('sr-company-logo-prod') ||
      resolved.includes('uploads/account/open_graph_logo') ||
      resolved.includes('assets.cdn.personio.de/logos/') ||
      resolved.includes('org-theme-logo') ||
      resolved.includes('/jobs/share_image') ||
      resolved.includes('/social_icons/') ||
      resolved.includes('/assets/logo');

    candidates.push({
      url: resolved,
      source: 'ogimage',
      confidence: isKnownCompanyLogoPath ? 'high' : 'medium',
    });
  }

  return candidates;
}

/**
 * Extracts <img> tags matching header/logo classes, ids, or alts from HTML.
 */
export function extractImgTagLogos(html: string, baseUrl: string, companyName?: string): ExtractedLogoCandidate[] {
  const candidates: ExtractedLogoCandidate[] = [];
  const regex = /<img[^>]+>/gi;
  let m: RegExpExecArray | null;

  while ((m = regex.exec(html)) !== null) {
    const tag = m[0];
    const srcMatch = tag.match(/src=["']([^"']+)["']/i);
    if (!srcMatch) continue;

    const rawSrc = srcMatch[1];
    const resolved = resolveRelativeUrl(decodeHtmlEntities(rawSrc), baseUrl);
    if (!resolved) continue;

    const altMatch = tag.match(/alt=["']([^"']*)["']/i);
    const altText = altMatch ? decodeHtmlEntities(altMatch[1].trim()) : undefined;

    if (isGenericPlatformUrlOrAlt(resolved, altText)) continue;

    const classMatch = tag.match(/class=["']([^"']*)["']/i);
    const idMatch = tag.match(/id=["']([^"']*)["']/i);
    const classesAndId = `${classMatch ? classMatch[1] : ''} ${idMatch ? idMatch[1] : ''}`.toLowerCase();

    // Check if tag indicators point to a logo
    const isLogoClass =
      classesAndId.includes('logo') ||
      classesAndId.includes('brand') ||
      classesAndId.includes('main-header');

    const isLogoAlt = altText && /logo|brand/i.test(altText);
    const isClientLogoCdn =
      resolved.includes('lever-client-logos') ||
      resolved.includes('external_greenhouse_job_boards/logos') ||
      resolved.includes('sr-company-logo-prod') ||
      resolved.includes('teamtailor-cdn.com') ||
      resolved.includes('recruiteecdn.com/image');

    const matchesCompany =
      companyName &&
      ((altText && looselyMatchesCompany(companyName, altText)) ||
        resolved.toLowerCase().includes(companyName.toLowerCase().replace(/[^a-z0-9]/g, '')));

    if (isLogoClass || isLogoAlt || isClientLogoCdn || matchesCompany) {
      candidates.push({
        url: resolved,
        source: 'headerimg',
        confidence: isClientLogoCdn || matchesCompany ? 'high' : 'medium',
        altText,
        rawTag: tag,
      });
    }
  }

  return candidates;
}

/**
 * Extracts icon / apple-touch-icon links from HTML.
 */
export function extractIconLogos(html: string, baseUrl: string): ExtractedLogoCandidate[] {
  const candidates: ExtractedLogoCandidate[] = [];
  const regex = /<link[^>]+rel=["']([^"']+)["'][^>]*>/gi;
  let m: RegExpExecArray | null;

  while ((m = regex.exec(html)) !== null) {
    const tag = m[0];
    const rel = m[1].toLowerCase();
    if (!rel.includes('icon') && !rel.includes('apple-touch-icon')) continue;

    const hrefMatch = tag.match(/href=["']([^"']+)["']/i);
    if (!hrefMatch) continue;

    const resolved = resolveRelativeUrl(decodeHtmlEntities(hrefMatch[1]), baseUrl);
    if (!resolved || isGenericPlatformUrlOrAlt(resolved)) continue;

    // Check for size attribute (e.g. sizes="192x192")
    const sizesMatch = tag.match(/sizes=["']([0-9]+)x([0-9]+)["']/i);
    let isHighRes = false;
    if (sizesMatch) {
      const w = parseInt(sizesMatch[1], 10);
      const h = parseInt(sizesMatch[2], 10);
      if (w >= 48 && h >= 48) isHighRes = true;
    }

    candidates.push({
      url: resolved,
      source: 'icon',
      confidence: isHighRes ? 'medium' : 'low',
    });
  }

  return candidates;
}

/**
 * Primary HTML extraction function combining JSON-LD, NextData, OpenGraph, Img tags, and Icons.
 */
export function extractLogosFromHtml(
  html: string,
  pageUrl: string,
  companyName?: string
): JobPageExtractionResult {
  const atsProvider = detectAtsProvider(pageUrl);

  // Extract page title
  let pageTitle: string | undefined;
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (titleMatch) {
    pageTitle = decodeHtmlEntities(titleMatch[1].trim());
  }

  const jsonLd = extractJsonLdLogos(html, pageUrl);
  const nextData = extractNextDataLogos(html, pageUrl);
  const ogImages = extractOgImageLogos(html, pageUrl);
  const imgTags = extractImgTagLogos(html, pageUrl, companyName);
  const icons = extractIconLogos(html, pageUrl);

  // Deduplicate and rank candidates
  const seen = new Set<string>();
  const candidates: ExtractedLogoCandidate[] = [];

  const add = (c: ExtractedLogoCandidate) => {
    if (!seen.has(c.url) && !isRecruitingOrBannerCandidate(c.url, c.altText, companyName)) {
      seen.add(c.url);
      candidates.push(c);
    }
  };

  // Preference ordering:
  // 1. JSON-LD (official Schema.org hiringOrganization.logo)
  // 2. Next.js / embedded state
  // 3. Header <img> (high confidence)
  // 4. Header <img> (medium confidence)
  // 5. og:image (high confidence)
  // 6. og:image (medium confidence)
  // 7. High-res icons (>= 48px)
  // 8. Low-res icons
  for (const c of jsonLd) add(c);
  for (const c of nextData) add(c);
  for (const c of imgTags.filter((x) => x.confidence === 'high')) add(c);
  for (const c of imgTags.filter((x) => x.confidence === 'medium')) add(c);
  for (const c of ogImages.filter((x) => x.confidence === 'high')) add(c);
  for (const c of ogImages.filter((x) => x.confidence === 'medium')) add(c);
  for (const c of icons.filter((x) => x.confidence === 'medium')) add(c);
  for (const c of icons.filter((x) => x.confidence === 'low')) add(c);

  return {
    candidates,
    pageTitle,
    atsProvider,
    method: 'static',
  };
}

/**
 * Tracks image hashes across companies to detect and reject generic platform logos:
 * - Repeated across >= 2 companies within the SAME ATS provider.
 * - Repeated across >= 3 companies GLOBALLY across all providers.
 */
export class PlatformLogoTracker {
  private atsHashToCompanies = new Map<string, Map<string, Set<string>>>();
  private globalHashToCompanies = new Map<string, Set<string>>();
  private knownGenericHashes = new Set<string>([
    // Oracle Cloud candidate experience default light-blue cloud icon
    '01a145ff020b80ce7edf9016021bf041cc55e736f5903f072a9c11b7db03dff0',
    // Eightfold default cropped icon
    '0856aa417bc015949e6d4aa8448eb3a95d7f1910efb8b2e118ae26c11370d0b7',
    // Known LinkedIn platform mark hash
    '337e5d4f0f7c6e461f7470af223daa5d',
  ]);

  constructor(
    public readonly globalThreshold: number = 2,
    public readonly atsThreshold: number = 2
  ) {}

  /** Record that a company produced this image hash, optionally under a specific ATS. */
  record(hash: string, companyKey: string, atsProvider?: string | null): void {
    if (!hash || !companyKey) return;

    // Record globally
    let globalSet = this.globalHashToCompanies.get(hash);
    if (!globalSet) {
      globalSet = new Set<string>();
      this.globalHashToCompanies.set(hash, globalSet);
    }
    globalSet.add(companyKey);
    if (globalSet.size >= this.globalThreshold) {
      this.knownGenericHashes.add(hash);
    }

    // Record per ATS provider
    if (atsProvider) {
      const provider = atsProvider.toLowerCase().trim();
      let atsMap = this.atsHashToCompanies.get(provider);
      if (!atsMap) {
        atsMap = new Map<string, Set<string>>();
        this.atsHashToCompanies.set(provider, atsMap);
      }
      let atsSet = atsMap.get(hash);
      if (!atsSet) {
        atsSet = new Set<string>();
        atsMap.set(hash, atsSet);
      }
      atsSet.add(companyKey);
      if (atsSet.size >= this.atsThreshold) {
        this.knownGenericHashes.add(hash);
      }
    }
  }

  /** Checks if a hash is repeated across >= 2 companies of the same ATS or >= 3 globally. */
  isGeneric(hash: string, atsProvider?: string | null): boolean {
    if (this.knownGenericHashes.has(hash)) return true;
    const globalCount = this.globalHashToCompanies.get(hash)?.size ?? 0;
    if (globalCount >= this.globalThreshold) return true;

    if (atsProvider) {
      const provider = atsProvider.toLowerCase().trim();
      const atsCount = this.atsHashToCompanies.get(provider)?.get(hash)?.size ?? 0;
      if (atsCount >= this.atsThreshold) return true;
    }

    return false;
  }

  isAtsGeneric(hash: string, atsProvider?: string | null): boolean {
    if (atsProvider) {
      const provider = atsProvider.toLowerCase().trim();
      const atsCount = this.atsHashToCompanies.get(provider)?.get(hash)?.size ?? 0;
      if (atsCount >= this.atsThreshold) return true;
    }
    return false;
  }

  getCompanyCount(hash: string, atsProvider?: string | null): number {
    if (atsProvider) {
      const provider = atsProvider.toLowerCase().trim();
      return this.atsHashToCompanies.get(provider)?.get(hash)?.size ?? 0;
    }
    return this.globalHashToCompanies.get(hash)?.size ?? 0;
  }

  getAllGenericHashes(): Set<string> {
    return new Set(this.knownGenericHashes);
  }

  loadState(filepath: string): void {
    try {
      if (fs.existsSync(filepath)) {
        const raw = JSON.parse(fs.readFileSync(filepath, 'utf8'));
        if (Array.isArray(raw.genericHashes)) {
          for (const h of raw.genericHashes) this.knownGenericHashes.add(h);
        }
        if (raw.atsHashes && typeof raw.atsHashes === 'object') {
          for (const [provider, hashes] of Object.entries(raw.atsHashes)) {
            let atsMap = this.atsHashToCompanies.get(provider);
            if (!atsMap) {
              atsMap = new Map();
              this.atsHashToCompanies.set(provider, atsMap);
            }
            for (const [hash, comps] of Object.entries(hashes as any)) {
              atsMap.set(hash, new Set(comps as string[]));
            }
          }
        }
      }
    } catch {}
  }

  saveState(filepath: string): void {
    try {
      const atsHashes: Record<string, Record<string, string[]>> = {};
      for (const [provider, map] of this.atsHashToCompanies.entries()) {
        atsHashes[provider] = {};
        for (const [hash, set] of map.entries()) {
          atsHashes[provider][hash] = Array.from(set);
        }
      }
      const data = {
        genericHashes: Array.from(this.knownGenericHashes),
        atsHashes,
      };
      fs.mkdirSync(path.dirname(filepath), { recursive: true });
      fs.writeFileSync(filepath, JSON.stringify(data));
    } catch {}
  }
}

/**
 * Checks whether an extracted candidate matches the company name or context.
 */
export function candidateMatchesCompany(
  candidate: ExtractedLogoCandidate,
  companyName: string,
  pageTitle?: string
): boolean {
  if (!companyName) return false;

  // JSON-LD and Next.js are structured explicitly for the job posting / company
  if (candidate.source === 'jsonld' || candidate.source === 'nextdata') {
    return true;
  }

  const cleanName = cleanCompanyForMatching(companyName);
  if (!cleanName) return true;

  // Alt text match
  if (candidate.altText && looselyMatchesCompany(companyName, candidate.altText)) {
    return true;
  }

  // URL or filename match
  const lowerUrl = candidate.url.toLowerCase();
  const slug = cleanName.replace(/\s+/g, '');
  if (slug.length >= 3 && lowerUrl.includes(slug)) {
    return true;
  }

  // Page title match
  if (pageTitle && looselyMatchesCompany(companyName, pageTitle)) {
    return true;
  }

  // If candidate is a Workday site logo, check if the site name contradicts company
  const workdaySiteMatch = candidate.url.match(/\.myworkdayjobs\.com\/([^/?#]+)\//i);
  if (workdaySiteMatch) {
    const site = workdaySiteMatch[1].toLowerCase();
    const genericSites = new Set(['external', 'careers', 'career', 'jobs', 'job', 'global', 'external_careers', 'careers-external', 'external-careers']);
    if (!genericSites.has(site)) {
      const siteClean = site.replace(/[^a-z0-9]/g, '');
      const compClean = cleanName.replace(/[^a-z0-9]/g, '');
      const compWords = companyName.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 2);
      const matchesWord = compWords.some(w => siteClean.includes(w) || w.includes(siteClean));
      const initials = compWords.map(w => w[0]).join('');
      const matchesInitials = initials.length >= 2 && (siteClean.includes(initials) || initials.includes(siteClean));
      if (!matchesWord && !matchesInitials && !siteClean.includes(compClean) && !compClean.includes(siteClean)) {
        return false;
      }
    }
  }

  // High-confidence source with no contradictory alt
  if (candidate.confidence === 'high') {
    return true;
  }

  return false;
}

export interface ImageBufferAnalysis {
  isBlank: boolean;
  isUpscaled: boolean;
  reason?: LogoRejectionReason;
  details?: string;
}

/**
 * Analyzes decoded image pixels to detect:
 * - Blank / all-white / transparent images
 * - Low variance images (solid monochromatic blocks)
 * - Visibly upscaled low-resolution images
 */
export function checkImageBufferQuality(
  buffer: Buffer,
  contentType?: string | null
): ImageBufferAnalysis {
  if (!buffer || buffer.length === 0) {
    return { isBlank: true, isUpscaled: false, reason: 'INVALID_IMAGE', details: 'Empty buffer' };
  }

  const ct = (contentType || '').toLowerCase();

  // SVG check
  if (
    ct.includes('svg') ||
    (buffer.length >= 4 && buffer.toString('utf8', 0, Math.min(buffer.length, 100)).includes('<svg'))
  ) {
    const text = buffer.toString('utf8');
    const clean = text.replace(/<!--[\s\S]*?-->/g, '').trim();
    if (clean.length < 50) {
      return { isBlank: true, isUpscaled: false, reason: 'BLANK_TRANSPARENT', details: 'SVG content too small/empty' };
    }
    const hasVisuals = /<(?:path|circle|ellipse|line|polygon|polyline|rect|text|image|use)\b/i.test(clean);
    if (!hasVisuals) {
      return { isBlank: true, isUpscaled: false, reason: 'BLANK_TRANSPARENT', details: 'SVG contains no visual shapes' };
    }
    return { isBlank: false, isUpscaled: false };
  }

  // Raster image decoding via small pure JS decoders (pngjs, jpeg-js)
  let width = 0;
  let height = 0;
  let data: Uint8Array | Buffer | null = null;
  let hasAlpha = false;

  // 1. Try PNG
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    try {
      const png = PNG.sync.read(buffer);
      width = png.width;
      height = png.height;
      data = png.data;
      hasAlpha = true;
    } catch {
      // Non-fatal, proceed
    }
  }

  // 2. Try JPEG
  if (!data && buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xd8) {
    try {
      const jpg = jpeg.decode(buffer, { useTArray: true });
      width = jpg.width;
      height = jpg.height;
      data = jpg.data;
      hasAlpha = false;
    } catch {
      // Non-fatal, proceed
    }
  }

  if (!data || width === 0 || height === 0) {
    return { isBlank: false, isUpscaled: false };
  }

  const totalPixels = width * height;
  let nonTransparent = 0;
  let whitePixels = 0;
  let nearWhitePixels = 0;
  let skinTonePixels = 0;
  let sumL = 0;
  let sumL2 = 0;

  let minX = width;
  let maxX = 0;
  let minY = height;
  let maxY = 0;

  const stepX = Math.max(1, Math.floor(width / 64));
  const stepY = Math.max(1, Math.floor(height / 64));
  const sampledColors = new Set<number>();

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const a = hasAlpha ? data[idx + 3] : 255;

      if (a <= 15) {
        continue;
      }

      nonTransparent++;
      const L = 0.299 * r + 0.587 * g + 0.114 * b;
      sumL += L;
      sumL2 += L * L;

      const isNearWhite = r >= 248 && g >= 248 && b >= 248;
      if (isNearWhite) {
        whitePixels++;
      } else {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }

      if (r >= 220 && g >= 220 && b >= 220) {
        nearWhitePixels++;
      }

      // Skin tone detection in RGB
      if (
        r > 95 &&
        g > 40 &&
        b > 20 &&
        Math.max(r, g, b) - Math.min(r, g, b) > 15 &&
        Math.abs(r - g) > 15 &&
        r > g &&
        r > b
      ) {
        skinTonePixels++;
      }

      if (x % stepX === 0 && y % stepY === 0) {
        sampledColors.add((r << 16) | (g << 8) | b);
      }
    }
  }

  // Check 1: Fully or near-fully transparent
  if (nonTransparent === 0 || nonTransparent / totalPixels < 0.005) {
    return {
      isBlank: true,
      isUpscaled: false,
      reason: 'BLANK_TRANSPARENT',
      details: `Visible pixels: ${nonTransparent}/${totalPixels}`,
    };
  }

  // Check 1B: Mostly empty (less than 4% visible pixels on transparent canvas)
  if (hasAlpha && nonTransparent / totalPixels < 0.04) {
    return {
      isBlank: true,
      isUpscaled: false,
      reason: 'MOSTLY_EMPTY',
      details: `Visible pixels: ${nonTransparent}/${totalPixels} (${((nonTransparent / totalPixels) * 100).toFixed(1)}% < 4%)`,
    };
  }

  // Check 2: White-on-transparent logos (faint or blank against white background)
  if (hasAlpha && nonTransparent > 0 && nonTransparent < totalPixels * 0.95) {
    const meanL = sumL / nonTransparent;
    const nwRatio = nearWhitePixels / nonTransparent;
    const transparentPixels = totalPixels - nonTransparent;
    const compSumL = sumL + transparentPixels * 255;
    const compSumL2 = sumL2 + transparentPixels * 255 * 255;
    const compMean = compSumL / totalPixels;
    const compVariance = compSumL2 / totalPixels - compMean * compMean;

    if (nwRatio >= 0.50 || meanL >= 215 || compVariance < 8.0) {
      return {
        isBlank: true,
        isUpscaled: false,
        reason: 'WHITE_ON_TRANSPARENT',
        details: `White-on-transparent logo: ${(nwRatio * 100).toFixed(1)}% near-white visible pixels (mean L=${meanL.toFixed(1)}, compVar=${compVariance.toFixed(1)})`,
      };
    }
  }

  // Check 2B: All white (or >= 98% near-white across visible pixels of solid image)
  if (whitePixels / nonTransparent >= 0.98) {
    return {
      isBlank: true,
      isUpscaled: false,
      reason: 'BLANK_ALL_WHITE',
      details: `White pixels: ${whitePixels}/${nonTransparent} (${((whitePixels / nonTransparent) * 100).toFixed(1)}%)`,
    };
  }

  // Check 2C: Photo detection (skin tone dominant or high entropy portrait ratio)
  const isSolidImage = !hasAlpha || nonTransparent >= totalPixels * 0.95;
  const skinRatio = nonTransparent > 0 ? skinTonePixels / nonTransparent : 0;
  const aspect = width / height;

  if (skinRatio > 0.18 && sampledColors.size > 200) {
    return {
      isBlank: true,
      isUpscaled: false,
      reason: 'PHOTO_OR_PROFILE',
      details: `Skin-tone dominant photo: ${(skinRatio * 100).toFixed(1)}% skin tone with ${sampledColors.size} unique sampled colors`,
    };
  }

  if (isSolidImage) {
    if (sampledColors.size > 800) {
      return {
        isBlank: true,
        isUpscaled: false,
        reason: 'PHOTO_OR_PROFILE',
        details: `High colour entropy photo: ${sampledColors.size} unique sampled colors`,
      };
    }
    if (aspect >= 0.70 && aspect <= 0.92 && sampledColors.size > 300) {
      return {
        isBlank: true,
        isUpscaled: false,
        reason: 'PHOTO_OR_PROFILE',
        details: `Portrait photo ratio (${width}x${height}, aspect ${aspect.toFixed(2)}) with ${sampledColors.size} colors`,
      };
    }
  }

  // Check 3: Low variance (monochromatic image)
  // For solid images (>= 95% non-transparent), check variance across pixels.
  // For images with transparent background, check variance against white canvas.
  if (isSolidImage) {
    const mean = sumL / nonTransparent;
    const variance = sumL2 / nonTransparent - mean * mean;
    if (variance < 5.0) {
      return {
        isBlank: true,
        isUpscaled: false,
        reason: 'LOW_VARIANCE',
        details: `Luminance variance: ${variance.toFixed(2)} < 5.0`,
      };
    }
  } else {
    // Composite over white background: transparent pixels are L=255
    const transparentPixels = totalPixels - nonTransparent;
    const compSumL = sumL + transparentPixels * 255;
    const compSumL2 = sumL2 + transparentPixels * 255 * 255;
    const compMean = compSumL / totalPixels;
    const compVariance = compSumL2 / totalPixels - compMean * compMean;
    if (compVariance < 5.0) {
      return {
        isBlank: true,
        isUpscaled: false,
        reason: 'LOW_VARIANCE',
        details: `Composite luminance variance: ${compVariance.toFixed(2)} < 5.0`,
      };
    }
  }

  // Check 4: Visibly upscaled low-res image
  // Check 4A: Bounding box of non-background content
  const visibleWidth = maxX >= minX ? maxX - minX + 1 : 0;
  const visibleHeight = maxY >= minY ? maxY - minY + 1 : 0;
  if (visibleWidth > 0 && visibleHeight > 0 && Math.min(visibleWidth, visibleHeight) < 24) {
    return {
      isBlank: false,
      isUpscaled: true,
      reason: 'VISIBLY_UPSCALED',
      details: `Visible mark size ${visibleWidth}x${visibleHeight} < 24px`,
    };
  }

  // Check 4B: Nearest-neighbor upscale transition alignment
  for (const scale of [2, 3, 4, 5, 6, 8]) {
    const effW = width / scale;
    const effH = height / scale;
    if (effW >= 48 && effH >= 48) continue;

    let nonBoundaryTransitions = 0;
    let totalTransitions = 0;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width - 1; x++) {
        const i1 = (y * width + x) * 4;
        const i2 = (y * width + x + 1) * 4;
        const diff =
          Math.abs(data[i1] - data[i2]) +
          Math.abs(data[i1 + 1] - data[i2 + 1]) +
          Math.abs(data[i1 + 2] - data[i2 + 2]);
        if (diff > 25) {
          totalTransitions++;
          if ((x + 1) % scale !== 0) {
            nonBoundaryTransitions++;
          }
        }
      }
    }

    if (totalTransitions >= 15 && nonBoundaryTransitions / totalTransitions < 0.05) {
      return {
        isBlank: false,
        isUpscaled: true,
        reason: 'VISIBLY_UPSCALED',
        details: `Pixel doubling detected at scale ${scale}x (effective size ${Math.round(effW)}x${Math.round(effH)} < 48px)`,
      };
    }
  }

  return { isBlank: false, isUpscaled: false };
}

/**
 * Validates a fetched image against all criteria:
 * - valid image format (PNG, JPEG, WebP, SVG, GIF, ICO)
 * - short side >= minSize (48px)
 * - not visibly upscaled from a low-res source
 * - aspect ratio <= 6:1 (rejects banners)
 * - og:image 1200x630 hero image without logo token rejected
 * - recruiting/hero banner keywords rejected
 * - not a blank / all-white / transparent or low-variance image
 * - not a repeated platform logo hash (>= 2 on same ATS, or >= 3 globally)
 */
export async function validateCandidateLogo(
  candidate: ExtractedLogoCandidate,
  rawBuffer: Buffer,
  rawContentType: string | null,
  companyKey: string,
  tracker: PlatformLogoTracker,
  minSize = 48,
  atsProvider?: string | null,
  companyName?: string
): Promise<ValidatedLogoResult | null> {
  // 1. Basic format check
  if (!isValidImage(rawBuffer, rawContentType)) {
    return {
      valid: false,
      url: candidate.url,
      source: candidate.source,
      contentType: rawContentType || '',
      bytes: rawBuffer,
      width: 0,
      height: 0,
      hash: '',
      rejectionReason: 'INVALID_IMAGE',
    };
  }

  // 2. Generic platform URL / alt validation
  if (isGenericPlatformUrlOrAlt(candidate.url, candidate.altText)) {
    return {
      valid: false,
      url: candidate.url,
      source: candidate.source,
      contentType: rawContentType || '',
      bytes: rawBuffer,
      width: 0,
      height: 0,
      hash: '',
      rejectionReason: 'GENERIC_PLATFORM_LOGO',
    };
  }

  // 3. Recruiting banner / hero keyword validation
  if (isRecruitingOrBannerCandidate(candidate.url, candidate.altText, companyName)) {
    return {
      valid: false,
      url: candidate.url,
      source: candidate.source,
      contentType: rawContentType || '',
      bytes: rawBuffer,
      width: 0,
      height: 0,
      hash: '',
      rejectionReason: 'RECRUITING_OR_BANNER_TEXT',
    };
  }

  // 3B. Photo / profile / avatar keyword validation
  if (isPhotoOrProfileCandidate(candidate.url, candidate.altText, companyName)) {
    return {
      valid: false,
      url: candidate.url,
      source: candidate.source,
      contentType: rawContentType || '',
      bytes: rawBuffer,
      width: 0,
      height: 0,
      hash: '',
      rejectionReason: 'PHOTO_OR_PROFILE',
    };
  }

  // 4. Dimensions check
  const dims = getImageDimensions(rawBuffer);
  if (!dims) {
    return {
      valid: false,
      url: candidate.url,
      source: candidate.source,
      contentType: rawContentType || '',
      bytes: rawBuffer,
      width: 0,
      height: 0,
      hash: '',
      rejectionReason: 'INVALID_IMAGE',
    };
  }

  // Short side check (< 64px or < minSize)
  if (dims.width < minSize || dims.height < minSize) {
    return {
      valid: false,
      url: candidate.url,
      source: candidate.source,
      contentType: rawContentType || '',
      bytes: rawBuffer,
      width: dims.width,
      height: dims.height,
      hash: '',
      rejectionReason: minSize <= 48 ? 'SHORT_SIDE_UNDER_48' : 'TINY_CREST_UNDER_64',
    };
  }

  // Extreme aspect ratio (> 6:1)
  const aspect = Math.max(dims.width / dims.height, dims.height / dims.width);
  if (aspect > 6.0) {
    return {
      valid: false,
      url: candidate.url,
      source: candidate.source,
      contentType: rawContentType || '',
      bytes: rawBuffer,
      width: dims.width,
      height: dims.height,
      hash: '',
      rejectionReason: 'EXTREME_ASPECT_RATIO',
    };
  }

  // og:image 1200x630 hero images with no logo token
  if (candidate.source === 'ogimage') {
    const isHeroSize =
      (dims.width === 1200 && dims.height === 630) ||
      (dims.width >= 1000 && dims.height >= 500 && aspect >= 1.7 && aspect <= 2.1);
    if (isHeroSize) {
      const hasLogoToken = /(?:logo|brand|icon|mark|emblem|symbol)/i.test(
        `${candidate.url} ${candidate.altText || ''}`
      );
      if (!hasLogoToken) {
        return {
          valid: false,
          url: candidate.url,
          source: candidate.source,
          contentType: rawContentType || '',
          bytes: rawBuffer,
          width: dims.width,
          height: dims.height,
          hash: '',
          rejectionReason: 'OG_HERO_NO_LOGO_TOKEN',
        };
      }
    }
  }

  // 5. Image quality / blank / upscaled check
  const quality = checkImageBufferQuality(rawBuffer, rawContentType);
  if (quality.isBlank || quality.isUpscaled) {
    return {
      valid: false,
      url: candidate.url,
      source: candidate.source,
      contentType: rawContentType || '',
      bytes: rawBuffer,
      width: dims.width,
      height: dims.height,
      hash: '',
      rejectionReason: quality.reason,
    };
  }

  // 6. Process image bytes (if needed) & compute hash
  const processed = await processImageBytes(rawBuffer, rawContentType);
  const finalBytes = processed ? processed.bytes : rawBuffer;
  const finalCt = processed ? processed.contentType : (rawContentType || 'image/png');
  const hash = crypto.createHash('sha256').update(finalBytes).digest('hex');

  // 7. Check if hash is already known as generic platform logo
  if (tracker.isGeneric(hash, atsProvider)) {
    const isAtsRepeat = tracker.isAtsGeneric(hash, atsProvider);
    return {
      valid: false,
      url: candidate.url,
      source: candidate.source,
      contentType: finalCt,
      bytes: finalBytes,
      width: dims.width,
      height: dims.height,
      hash,
      rejectionReason: isAtsRepeat ? 'REPEATED_ATS_HASH' : 'REPEATED_GLOBAL_HASH',
    };
  }

  // Record this company for this hash
  tracker.record(hash, companyKey, atsProvider);

  // If after recording it hit the threshold, reject it!
  if (tracker.isGeneric(hash, atsProvider)) {
    const isAtsRepeat = tracker.isAtsGeneric(hash, atsProvider);
    return {
      valid: false,
      url: candidate.url,
      source: candidate.source,
      contentType: finalCt,
      bytes: finalBytes,
      width: dims.width,
      height: dims.height,
      hash,
      rejectionReason: isAtsRepeat ? 'REPEATED_ATS_HASH' : 'REPEATED_GLOBAL_HASH',
    };
  }

  return {
    valid: true,
    url: candidate.url,
    source: candidate.source,
    contentType: finalCt,
    bytes: finalBytes,
    width: dims.width,
    height: dims.height,
    hash,
  };
}

/**
 * Optional Playwright fallback for SPA pages that need JS rendering.
 * Runs one browser at a time with strict memory safety.
 */
let playwrightBrowserLock = false;

export async function extractViaPlaywright(
  url: string,
  timeoutMs = 12000
): Promise<ExtractedLogoCandidate[]> {
  // If lock is held, wait or return empty to keep memory small and prevent parallel browser contention
  if (playwrightBrowserLock) {
    return [];
  }
  playwrightBrowserLock = true;

  try {
    // Attempt dynamic require of playwright or playwright-core
    let pw: any = null;
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      pw = require('/tmp/pw-throwaway/node_modules/playwright-core');
    } catch {
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        pw = require('playwright');
      } catch {}
    }

    if (!pw || !pw.chromium) {
      return [];
    }

    const chromePath =
      process.env.CHROME_BIN ||
      process.env.HOME + '/.cache/ms-playwright/chromium-1148/chrome-linux/chrome';

    const browser = await pw.chromium.launch({
      executablePath: chromePath,
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
    });

    try {
      const page = await browser.newPage();
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });

      // Wait a moment for dynamic logo rendering if present
      await page.waitForTimeout(1000);

      const html = await page.content();
      const extracted = extractLogosFromHtml(html, url);
      await page.close();
      return extracted.candidates.map((c) => ({ ...c, source: 'playwright' as const }));
    } finally {
      await browser.close();
    }
  } catch {
    return [];
  } finally {
    playwrightBrowserLock = false;
  }
}
