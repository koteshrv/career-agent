// CareerAgent: adds a "Queue" button to the LinkedIn / Naukri job page you are viewing.
// Nothing is clicked, paged or fetched on your behalf: the job is read from the page you
// have open, kept in chrome.storage.local, and only leaves the browser when you press
// "Process Queue" in the popup, which sends it to your own CareerAgent backend.
// jobKey() comes from lib.js, loaded first by the manifest.

const SITES = {
  linkedin: {
    title: ['.job-details-jobs-unified-top-card__job-title h1', '.job-details-jobs-unified-top-card__job-title',
      '.jobs-unified-top-card__job-title', '.top-card-layout__title', 'h1'],
    company: ['.job-details-jobs-unified-top-card__company-name a', '.job-details-jobs-unified-top-card__company-name',
      '.jobs-unified-top-card__company-name a', '.jobs-unified-top-card__company-name', '.topcard__org-name-link'],
    description: ['.jobs-description__content', '.jobs-description-content__text', '#job-details',
      '.jobs-description', '.description__text'],
    // Native action buttons we sit next to; list/side-rail cards are skipped.
    anchor: (t) => t === 'apply' || t.includes('easy apply') || t === 'save' || t === 'saved',
    skip: '.job-card-container, .job-card-list, .discover-entity-type-card, .scaffold-layout__list',
  },
  naukri: {
    title: ['[class*="jd-header-title"]', 'h1'],
    company: ['[class*="jd-header-comp-name"] a', '[class*="jd-header-comp-name"]'],
    description: ['[class*="job-desc-container"]', '[class*="dang-inner-html"]', '.job-desc'],
    anchor: (t) => t === 'apply' || t === 'save' || t.includes('apply on company site') || t.includes('apply on recruiter site'),
    skip: '.jobTuple, .srp-jobtuple-wrapper, .cust-job-tuple',
  },
};

const site = location.hostname.endsWith('linkedin.com') ? SITES.linkedin : SITES.naukri;

function firstText(selectors) {
  for (const sel of selectors) {
    const text = document.querySelector(sel)?.innerText?.trim();
    if (text) return text;
  }
  return '';
}

function inject() {
  let btn = document.querySelector('.ca-save-btn');
  if (!btn && jobKey(location.href)) {
    const native = [...document.querySelectorAll('button, a')].find((el) =>
      site.anchor((el.innerText || '').trim().toLowerCase()) && !el.closest(site.skip));
    if (!native?.parentElement) return;
    btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ca-save-btn';
    btn.addEventListener('click', onQueueClick);
    if (site === SITES.naukri) {
      // Borrow Naukri's own button classes so it matches; undo its fixed width.
      btn.className = `${native.className} ca-save-btn`;
      btn.style.cssText = 'width:auto;min-width:max-content;white-space:nowrap;margin-left:12px;';
      native.parentElement.appendChild(btn);
    } else {
      btn.style.cssText = 'border:none;border-radius:16px;height:32px;padding:0 16px;margin-left:8px;color:#fff;' +
        'font:600 14px system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;cursor:pointer;';
      (native.parentElement.parentElement || native.parentElement).appendChild(btn);
    }
  }
  if (btn) refreshButton(btn);
}

async function refreshButton(btn = document.querySelector('.ca-save-btn')) {
  const key = btn && jobKey(location.href);
  if (!key) return;
  const { jobQueue = [], processedJobs = [] } = await chrome.storage.local.get(['jobQueue', 'processedJobs']);
  const state = processedJobs.includes(key.url) ? 'Sent'
    : jobQueue.some((j) => j.id === key.id || j.url === key.url) ? 'Queued' : 'Queue';
  if (btn.textContent !== state) btn.textContent = state;
  if (site === SITES.linkedin) btn.style.backgroundColor = { Sent: '#057642', Queued: '#ea580c', Queue: '#0a66c2' }[state];
}

async function onQueueClick(e) {
  e.preventDefault();
  e.stopPropagation();
  const key = jobKey(location.href);
  if (!key) return showToast("Couldn't find a job id on this page, so nothing was queued.", 'error');
  const { jobQueue = [] } = await chrome.storage.local.get('jobQueue');
  const i = jobQueue.findIndex((j) => j.id === key.id || j.url === key.url);
  if (i >= 0) {
    jobQueue.splice(i, 1);
    showToast('Removed from your CareerAgent queue.');
  } else {
    const description = firstText(site.description);
    if (!description) return showToast("Couldn't find the job description yet. Scroll to it and try again.", 'error');
    jobQueue.push({
      id: key.id,
      url: key.url,
      title: firstText(site.title),
      company: firstText(site.company).split('\n')[0].trim(),
      page_title: document.title,
      description,
    });
    showToast('Added to your CareerAgent queue. Open the extension to send it.');
  }
  await chrome.storage.local.set({ jobQueue });
}

function showToast(message, kind = 'ok') {
  let box = document.getElementById('ca-toast-container');
  if (!box) {
    box = document.createElement('div');
    box.id = 'ca-toast-container';
    box.style.cssText = 'position:fixed;bottom:24px;left:24px;display:flex;flex-direction:column-reverse;gap:12px;z-index:999999;pointer-events:none;';
    document.body.appendChild(box);
  }
  const toast = document.createElement('div');
  toast.textContent = message;
  toast.style.cssText = 'background:#1e293b;color:#f8fafc;padding:12px 20px;border-radius:8px;box-shadow:0 10px 25px -5px rgba(0,0,0,.2);' +
    `font:500 14px system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;border-left:4px solid ${kind === 'error' ? '#ef4444' : '#10b981'};`;
  box.prepend(toast);
  setTimeout(() => toast.remove(), 4000);
}

// LinkedIn and Naukri are SPAs: re-check (debounced) whenever the page re-renders, and
// whenever the popup changes the queue, so the button tracks the job on screen.
let scheduled = false;
new MutationObserver(() => {
  if (scheduled) return;
  scheduled = true;
  setTimeout(() => { scheduled = false; inject(); }, 300);
}).observe(document.body, { childList: true, subtree: true });
chrome.storage.onChanged.addListener(() => refreshButton());
inject();
