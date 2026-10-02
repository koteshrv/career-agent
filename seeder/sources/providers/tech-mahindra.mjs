// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Tech Mahindra careers portal — a classic ASP.NET WebForms search page (no
// public JSON API). The search box is a postback: GET the page for a fresh
// __VIEWSTATE/__VIEWSTATEGENERATOR/__EVENTVALIDATION triple, then POST them
// back alongside the keyword in the async-postback form fields the page's
// own JS sends. Single-company adapter (ported from the working Python
// version this replaces) — explicit-only, no detect().

import { fetchTextWithRetry, makeHttpCtx } from './_http.mjs';
import { extractJobsFromText } from './_generic-extract.mjs';

const ASPNET_FIELD_RE = (name) => new RegExp(`id="${name}"\\s+value="(.*?)"`);

/** @type {Provider} */
export default {
  id: 'tech-mahindra',

  async fetch(entry, ctx) {
    const url = entry.url || entry.careers_url || 'https://careers.techmahindra.com/';
    const noResultsText = String(entry.no_results_text || '0 results').toLowerCase();
    const keywords = Array.isArray(entry.keywords) && entry.keywords.length ? entry.keywords : [''];

    const searchUrl = url.endsWith('/') ? url + 'CurrentOpportunity.aspx' : url;
    
    const headers = {
      'Accept': '*/*',
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'X-Requested-With': 'XMLHttpRequest',
    };

    const seen = new Set();
    const jobs = [];
    for (const keyword of keywords) {
      let getText;
      try {
        getText = await fetchTextWithRetry(ctx, searchUrl, { redirect: 'error' });
      } catch (err) {
        console.error(`⚠️  tech-mahindra: page fetch failed — ${err.message}`);
        continue;
      }

      const viewstate = getText.match(ASPNET_FIELD_RE('__VIEWSTATE'))?.[1];
      const viewstategen = getText.match(ASPNET_FIELD_RE('__VIEWSTATEGENERATOR'))?.[1];
      const eventval = getText.match(ASPNET_FIELD_RE('__EVENTVALIDATION'))?.[1];
      if (viewstate === undefined || viewstategen === undefined || eventval === undefined) {
        console.error('⚠️  tech-mahindra: ASP.NET postback fields not found — page layout may have changed');
        continue;
      }

      const payload = new URLSearchParams({
        'ctl00$ContentPlaceHolder1$ToolkitScriptManager1': 'ctl00$ContentPlaceHolder1$ctl05|ctl00$ContentPlaceHolder1$btnFreeSearch',
        'ctl00$ContentPlaceHolder1$txtAdvanceSearch': keyword,
        'ctl00$ContentPlaceHolder1$ddlCountry': 'Select country',
        'ctl00$ContentPlaceHolder1$ddlState': '0',
        'ctl00$ContentPlaceHolder1$ddlCity': '0',
        'ctl00$ContentPlaceHolder1$ddlMinExp': '0',
        'ctl00$ContentPlaceHolder1$ddlTotExpYears': '0',
        '__EVENTTARGET': '',
        '__EVENTARGUMENT': '',
        '__LASTFOCUS': '',
        '__VIEWSTATE': viewstate,
        '__VIEWSTATEGENERATOR': viewstategen,
        '__VIEWSTATEENCRYPTED': '',
        '__EVENTVALIDATION': eventval,
        '__ASYNCPOST': 'true',
        'ctl00$ContentPlaceHolder1$btnFreeSearch': 'Search',
      });

      let postText;
      try {
        postText = await fetchTextWithRetry(ctx, searchUrl, { method: 'POST', headers, body: payload.toString(), redirect: 'error' });
      } catch (err) {
        console.error(`⚠️  tech-mahindra: search postback failed (keyword "${keyword}") — ${err.message}`);
        continue;
      }
      if (postText.toLowerCase().includes(noResultsText)) continue;

      const regex = /HdnJobCode"[^>]*value="(\d+)"[\s\S]*?<span>([^<]*)<\/span>[\s\S]*?<div[^>]*>\s*([^<]+?)\s*<\/div>([\s\S]{1,1000}?)<input type="submit"/g;
      let match;
      while ((match = regex.exec(postText)) !== null) {
        const jid = match[1];
        const category = match[2].trim();
        const title = match[3].trim();
        const detailsBlock = match[4];
        const skillMatch = detailsBlock.match(/Skill Set\s*<\/b>\s*:\s*([^<\r\n]+)/i);
        const expMatch = detailsBlock.match(/Experience\s*<\/b>\s*:\s*([^<\r\n]+)/i);
        const locMatch = detailsBlock.match(/Location(?:<\/b>\s*:|:\s*<\/b>)\s*([^<\r\n]+)/i);
        const location = locMatch ? locMatch[1].trim() : 'Remote / Unspecified';
        const skills = skillMatch ? skillMatch[1].trim() : '';
        const experience = expMatch ? expMatch[1].trim() : '';

        // CurrentOpportunity.aspx?JobCode=X lands on the search page if visited directly,
        // but keeps the JobCode in the URL as a stable identifier for tracking and deduplication.
        const href = `https://careers.techmahindra.com/CurrentOpportunity.aspx?JobCode=${jid}`;
        if (!title || seen.has(jid)) continue;
        seen.add(jid);

        // Build informative description from the search card metadata
        const descParts = [];
        if (category) descParts.push(`Category: ${category}`);
        if (title) descParts.push(`Role: ${title}`);
        if (skills) descParts.push(`Key Skills: ${skills}`);
        if (experience) descParts.push(`Required Experience: ${experience}`);
        if (location) descParts.push(`Location: ${location}`);
        const description = descParts.join('\n');

        jobs.push({
          title,
          url: href,
          company: entry.name || 'Tech Mahindra',
          location,
          description,
          skip_jd_fetch: true,
        });
      }
    }
    return jobs;
  },
};
