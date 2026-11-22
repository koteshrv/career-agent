# Company logos

`GET /v1/logos/:company` (`src/logos.ts`, image handling in `src/logoImage.ts`). Stored in `company_logos` (bytea, 30-day cache, positive and negative).

## Waterfall (`fetchLogoForDomain`, one domain)

Candidates are fetched best source first. Each is decoded and normalised to webp (sharp) and scored by its real shortest side (an SVG counts as a 256px render). The walk stops as soon as a candidate reaches `LOGO_GOOD_PX` (128) or is an SVG; otherwise the best score wins, ties go to the higher tier.

1. `override`: curated direct URL (`company_logo_overrides` / `LOGO_URL_OVERRIDES`). The route serves it before the domain lookup and never flags it low-res.
2. `wikidata`: search the company name, keep the entity whose official website (P856) host matches the domain, take its logo (P154) from Commons (SVG rasterised at 256px). Cached 24 h per domain in memory. Uses `wbgetclaims` per property (a full claim list of a big company is megabytes).
3. `simpleicons`: not implemented (no `simple-icons` dependency installed; monochrome, low coverage).
4. `site`: `/apple-touch-icon.png`, `<link rel=icon|apple-touch-icon>` by declared size (largest first, max 5), `manifest` icons (2 largest), `og:image` only if square-ish (0.75-1.34), `/favicon.ico` only while nothing >= 64px was found.
5. `google`: s2 favicons `sz=256`, rejected under 48px (the 16px globe for unknown sites).

## Quality rules

- `LOGO_MIN_PX` = 64 (`src/logoImage.ts`). The best candidate under it is stored with `low_res = true` (plus `width`, `height`, `via`); the endpoint answers 404 for it unless `?allow_low=1`, so the web shows its monogram. Output is never upscaled (`withoutEnlargement`, except SVG).
- Output is always `image/webp`, longest side <= 256 (`LOGO_OUT_PX`). ICO: the largest embedded PNG or 32-bit BMP is extracted (other BMP depths are skipped). Undecodable input is dropped, never passed through. Legacy rows stored as `image/x-icon` are re-encoded on first read, or 404 if undecodable.
- Flat single-colour or fully transparent rasters (>= 8px) are rejected as placeholders.
- `sharp` is a real dependency now. Without it nothing can be normalised (only png/jpeg/webp/gif pass through), which was why favicons were served raw as `image/x-icon`.

## Tools

- `scripts/refetch-lowres-logos.ts [file]` input `company_key|WxH` lines; dry-run by default, `--write` stores only strictly better images and prints a before/after size summary.
- `scripts/discover-domains.ts --write` only stores a discovered domain when `domainLooksLikeCompany` holds, keyed by `companyKey`.
