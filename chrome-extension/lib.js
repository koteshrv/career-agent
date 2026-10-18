// Pure helpers shared by content_script.js and popup.js; tests/chrome-extension.test.mjs
// loads this file under Node, so keep it free of DOM and chrome.* calls.

// Stable id + canonical URL for the job a LinkedIn / Naukri page shows, or null when the
// page isn't a single job (no id means nothing is queued).
function jobKey(href) {
  let u;
  try { u = new URL(href); } catch { return null; }
  if (/(^|\.)linkedin\.com$/.test(u.hostname)) {
    const id = u.searchParams.get('currentJobId') || (u.pathname.match(/^\/jobs\/view\/(?:[^/]*-)?(\d+)\/?$/) || [])[1];
    return id && /^\d+$/.test(id) ? { id: `linkedin:${id}`, url: `https://www.linkedin.com/jobs/view/${id}/` } : null;
  }
  if (/(^|\.)naukri\.com$/.test(u.hostname)) {
    const id = (u.pathname.match(/^\/job-listings-[^/]*?-(\d{6,})\/?$/) || [])[1];
    return id ? { id: `naukri:${id}`, url: `https://www.naukri.com${u.pathname.replace(/\/$/, '')}` } : null;
  }
  return null;
}

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

// Validate the backend URL typed into the popup. `local` URLs are covered by the
// manifest's host_permissions; anything else needs an optional permission at login.
function parseBackendUrl(raw) {
  const u = new URL(String(raw).trim());
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Backend URL must start with http:// or https://');
  const local = LOCAL_HOSTS.includes(u.hostname);
  return {
    base: (u.origin + u.pathname).replace(/\/+$/, ''),
    local,
    insecure: u.protocol === 'http:' && !local,
    permission: `${u.protocol}//${u.hostname}/*`,
  };
}

if (typeof module === 'object') module.exports = { jobKey, parseBackendUrl };
