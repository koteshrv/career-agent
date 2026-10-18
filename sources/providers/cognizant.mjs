// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Cognizant (careers.cognizant.com, Happy Dance / Ph.Creative).
//
// The search pages are server-rendered: /global-en/jobs/?pagesize=50&page=N
// lists 50 cards, each with the posting's location ("BANGALORE, Karnataka,
// India", several joined by " / "). Filtering by `pattern` (Hybrid / Work from
// Home / Work from Office) gives the work arrangement, which the cards do not
// show; it is appended EXL/IBM-style ("... · Hybrid") and lifted back out by
// database.geo.normalize_location. ~2,100 jobs = ~43 pages + ~41 pattern pages.
//
// The sitemap is the fallback when the search pages are refused: it lists the
// same jobs (once per locale; global-en is kept) but carries no location, so
// every job came out "Unknown" and none of Cognizant's India jobs reached India
// results while it was the only source.

import { BROWSER_LIKE_USER_AGENT, fetchTextWithRetry, sleep } from './_http.mjs'
import { decodeEntities } from './_html-entities.mjs'

const ORIGIN = 'https://careers.cognizant.com'
const SEARCH_URL = `${ORIGIN}/global-en/jobs/`
const SITEMAP_URL = `${ORIGIN}/sitemap.xml`
const PAGE_SIZE = 50 // the site's maximum
const MAX_PAGES = 120
const INTER_PAGE_DELAY_MS = 250
const PATTERNS = { Hybrid: 'Hybrid', 'Work from Home': 'Remote', 'Work from Office': 'On-site' }

const CARD_RE = /<div class="card card-job" data-id="[^"]*">([\s\S]*?)<\/ul>/g
const LINK_RE = /<a class="stretched-link js-view-job" href="(\/global-en\/jobs\/[^"]+)">([\s\S]*?)<\/a>/
const META_RE = /<li class="list-inline-item">\s*([\s\S]*?)\s*<\/li>/

const clean = s => decodeEntities(s.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim()

/** Pure: one search page -> [{ title, url, location }]. */
export function parseCognizantSearch (html) {
  const out = []
  for (const [, card] of String(html || '').matchAll(CARD_RE)) {
    const link = LINK_RE.exec(card)
    if (!link) continue
    const title = clean(link[2])
    if (!title) continue
    const meta = META_RE.exec(card)
    out.push({ title, url: ORIGIN + link[1], location: meta ? clean(meta[1]) : '' })
  }
  return out
}

/** Pure: sitemap XML -> [{ title, url, location: 'Unknown', postedAt }] (global-en only). */
export function parseCognizantSitemap (xml) {
  const titleCase = slug => slug.split('-').filter(Boolean).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')
  const re = /<loc>(https:\/\/careers\.cognizant\.com\/global-en\/jobs\/\d+\/([^<]+)\/)<\/loc>\s*<lastmod>([^<]+)<\/lastmod>/gi
  const out = []
  for (const [, url, slug, lastmod] of String(xml || '').matchAll(re)) {
    const ms = Date.parse(lastmod)
    out.push({ title: titleCase(slug) || 'Unknown', url, location: 'Unknown', postedAt: Number.isFinite(ms) ? ms : undefined })
  }
  return out
}

async function walk (ctx, pattern, maxPages) {
  const jobs = []
  for (let page = 1; page <= maxPages; page++) {
    if (page > 1) await sleep(INTER_PAGE_DELAY_MS, ctx)
    const q = new URLSearchParams({ pagesize: String(PAGE_SIZE), page: String(page) })
    if (pattern) q.set('pattern', pattern)
    const html = await fetchTextWithRetry(ctx, `${SEARCH_URL}?${q}`, {
      headers: { 'user-agent': BROWSER_LIKE_USER_AGENT, accept: 'text/html' }, timeoutMs: 30_000,
    })
    const rows = parseCognizantSearch(html)
    jobs.push(...rows)
    if (rows.length < PAGE_SIZE) break
  }
  return jobs
}

/** @type {Provider} */
export default {
  id: 'cognizant',

  async fetch (entry, ctx) {
    const company = entry.company || entry.name || 'Cognizant'
    const maxPages = Number(ctx?.maxPages) > 0 ? Number(ctx.maxPages) : MAX_PAGES
    let listed
    try {
      listed = await walk(ctx, '', maxPages)
    } catch (err) {
      if (ctx?.maxPages) throw err
      console.warn(`[cognizant] search pages failed (${err?.message || err}); falling back to the sitemap, without locations`)
      listed = []
    }
    if (!listed.length) {
      const xml = await fetchTextWithRetry(ctx, SITEMAP_URL)
      return parseCognizantSitemap(xml).map(j => ({ ...j, company }))
    }

    const workplace = new Map()
    for (const [pattern, label] of Object.entries(PATTERNS)) {
      try {
        for (const j of await walk(ctx, pattern, maxPages)) if (!workplace.has(j.url)) workplace.set(j.url, label)
      } catch (err) {
        console.warn(`[cognizant] pattern "${pattern}" failed: ${err?.message || err}; those jobs keep no work arrangement`)
      }
    }

    const seen = new Set()
    const jobs = []
    for (const j of listed) {
      if (seen.has(j.url)) continue
      seen.add(j.url)
      const wp = workplace.get(j.url)
      jobs.push({ ...j, company, location: [j.location || 'Unknown', wp].filter(Boolean).join(' · ') })
    }
    return jobs
  }
}
