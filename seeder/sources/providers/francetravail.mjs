// @ts-check
/** @typedef {import("./_types.js").Provider} Provider */
/** @typedef {import("./_types.js").PortalEntry} PortalEntry */
/** @typedef {import("./_types.js").Context} Context */
/** @typedef {import("./_types.js").Job} Job */

import { fetchJsonWithRetry, sleep } from "./_http.mjs";
import { safeEncodeURIComponent } from "./_safe-url.mjs";

// France Travail (formerly Pôle Emploi) provider — France public employment service.
// Uses the official partner API (api.francetravail.io / francetravail.io developer portal).
//
// Keyed source: reads FRANCETRAVAIL_CLIENT_ID and FRANCETRAVAIL_CLIENT_SECRET.
// When unconfigured, safely skips network requests and logs instructions.

const TOKEN_URL = "https://entreprise.francetravail.fr/connexion/oauth2/access_token?realm=%2Fpartenaire";
const SEARCH_URL = "https://api.francetravail.io/partenaire/offresdemploi/v2/offres/search";
const TRUSTED_HOST = "api.francetravail.io";
const DEFAULT_MAX_PAGES = 5;
const MAX_PAGES_CAP = 25;
const PAGE_SIZE = 50;
const INTER_REQUEST_DELAY_MS = 2500;

/**
 * @param {any} o
 * @param {string} fallbackCompany
 * @returns {Job | null}
 */
export function normalizeJob(o, fallbackCompany) {
  if (!o || !o.id) return null;

  const encId = safeEncodeURIComponent(o.id);
  if (!encId) return null;

  const title = String(o.intitule || "").trim();
  if (!title) return null;

  const company = String(o.entreprise?.nom || fallbackCompany || "Employeur France").trim();
  const url = o.origineOffre?.urlOrigine || `https://candidat.francetravail.fr/offres/recherche/detail/${encId}`;
  const location = String(o.lieuTravail?.libelle || "France").trim();

  const posted = o.dateCreation ? Date.parse(o.dateCreation) : NaN;

  return {
    title,
    company,
    location,
    url,
    ...(Number.isFinite(posted) ? { postedAt: posted } : {}),
  };
}

/** @type {Provider} */
export default {
  id: "francetravail",

  detect(entry) {
    if (entry?.provider === "francetravail") return { url: SEARCH_URL };
    if (entry?.careers_url && /francetravail\.fr|pole-emploi\.fr/i.test(entry.careers_url)) {
      return { url: SEARCH_URL };
    }
    return null;
  },

  async fetch(entry, ctx) {
    const clientId = process.env.FRANCETRAVAIL_CLIENT_ID;
    const clientSecret = process.env.FRANCETRAVAIL_CLIENT_SECRET;

    if (!clientId || !clientSecret) {
      console.warn("francetravail: FRANCETRAVAIL_CLIENT_ID / FRANCETRAVAIL_CLIENT_SECRET not set; skipping live pull (register free at francetravail.io)");
      return [];
    }

    // 1. Obtain OAuth token
    const tokenParams = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: clientId,
      client_secret: clientSecret,
      scope: "api_offresdemploiv2 o2dsoffre",
    });

    const tokenRes = /** @type {any} */ (await fetchJsonWithRetry(ctx, TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: tokenParams.toString(),
      redirect: "error",
    }));

    const accessToken = tokenRes?.access_token;
    if (!accessToken) throw new Error("francetravail: failed to obtain access token");

    const entryMaxPages = Number.isInteger(entry?.max_pages) && (entry.max_pages ?? 0) > 0
      ? Math.min(entry.max_pages ?? DEFAULT_MAX_PAGES, MAX_PAGES_CAP)
      : DEFAULT_MAX_PAGES;
    const maxPages = Math.min(
      entryMaxPages,
      Number.isInteger(ctx?.maxPages) && (ctx.maxPages ?? 0) > 0 ? (ctx.maxPages ?? Infinity) : Infinity,
    );

    const jobs = [];
    const seen = new Set();

    for (let page = 1; page <= maxPages; page++) {
      if (page > 1) await sleep(INTER_REQUEST_DELAY_MS, ctx);

      const start = (page - 1) * PAGE_SIZE;
      const end = start + PAGE_SIZE - 1;

      const targetUrl = new URL(SEARCH_URL);
      if (targetUrl.hostname !== TRUSTED_HOST) {
        throw new Error(`francetravail: untrusted host ${targetUrl.hostname}`);
      }
      targetUrl.searchParams.set("range", `${start}-${end}`);
      targetUrl.searchParams.set("sort", "1");

      const res = /** @type {any} */ (await fetchJsonWithRetry(ctx, targetUrl.href, {
        method: "GET",
        headers: {
          "Authorization": `Bearer ${accessToken}`,
          "Accept": "application/json",
        },
        redirect: "error",
      }));

      const items = res?.resultats;
      if (!Array.isArray(items) || items.length === 0) break;

      let fresh = 0;
      for (const item of items) {
        const job = normalizeJob(item, entry.name);
        if (!job || seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
        fresh++;
      }

      if (fresh === 0 || items.length < PAGE_SIZE) break;
    }

    return jobs;
  },
};
