// parseBackendUrl() comes from lib.js.
document.addEventListener('DOMContentLoaded', () => {
  const $ = (id) => document.getElementById(id);
  const apiUrlInput = $('apiUrl');
  const loginBtn = $('loginBtn');
  const processBtn = $('processBtn');
  const queueList = $('queueList');
  const statusDiv = $('status');

  let jobQueue = [];

  const unreachable = (base) => new Error(`Can't reach your CareerAgent at ${base} — is it running?`);

  // fetch() rejects with a TypeError only when the server can't be reached at all.
  async function call(base, path, init) {
    try {
      return await fetch(`${base}${path}`, init);
    } catch (err) {
      if (err instanceof TypeError) throw unreachable(base);
      throw err;
    }
  }

  function showStatus(message, className) {
    statusDiv.className = className;
    statusDiv.textContent = message;
  }

  function showView(name, username) {
    $('loginView').classList.toggle('hidden', name !== 'login');
    $('actionView').classList.toggle('hidden', name !== 'action');
    $('settingsView').classList.toggle('hidden', name !== 'settings');
    $('profileBtn').classList.toggle('hidden', name === 'login');
    if (username) $('activeUser').textContent = username;
    showStatus('', '');
    if (name === 'action') renderQueue();
  }

  function checkUrlWarning() {
    let insecure = false;
    try { insecure = parseBackendUrl(apiUrlInput.value).insecure; } catch { /* reported on login */ }
    $('urlWarning').classList.toggle('hidden', !insecure);
  }

  chrome.storage.local.get(['token', 'apiUrl', 'username', 'jobQueue'], (result) => {
    if (result.apiUrl) apiUrlInput.value = result.apiUrl;
    jobQueue = result.jobQueue || [];
    checkUrlWarning();
    showView(result.token ? 'action' : 'login', result.username || 'admin');
  });

  apiUrlInput.addEventListener('input', checkUrlWarning);
  $('profileBtn').addEventListener('click', () => showView('settings'));
  $('backBtn').addEventListener('click', () => showView('action'));

  function renderQueue() {
    queueList.replaceChildren();
    $('queueCount').textContent = jobQueue.length;
    processBtn.disabled = jobQueue.length === 0;

    jobQueue.forEach((job, index) => {
      const li = document.createElement('li');
      li.className = 'queue-item';

      const span = document.createElement('span');
      const label = job.title ? `${job.title}${job.company ? ` · ${job.company}` : ''}` : job.page_title;
      span.textContent = label;
      span.title = label;
      span.style.cursor = 'pointer';
      span.addEventListener('click', () => chrome.tabs.create({ url: job.url }));
      span.addEventListener('mouseenter', () => { span.style.textDecoration = 'underline'; });
      span.addEventListener('mouseleave', () => { span.style.textDecoration = 'none'; });

      const rmBtn = document.createElement('button');
      rmBtn.className = 'remove-btn';
      rmBtn.title = 'Remove';
      rmBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';
      rmBtn.onclick = () => {
        jobQueue.splice(index, 1);
        chrome.storage.local.set({ jobQueue }, renderQueue);
      };

      li.append(span, rmBtn);
      queueList.appendChild(li);
    });
  }

  loginBtn.addEventListener('click', async () => {
    const username = $('username').value.trim();
    const password = $('password').value;
    let backend;
    try {
      backend = parseBackendUrl(apiUrlInput.value);
    } catch (err) {
      return showStatus(err.message.startsWith('Backend') ? err.message : 'Enter a valid backend URL, e.g. http://127.0.0.1:8000', 'error');
    }
    if (!username || !password) return showStatus('Please enter credentials', 'error');

    loginBtn.disabled = true;
    loginBtn.textContent = 'Authenticating...';
    showStatus('', '');
    try {
      // localhost/127.0.0.1 are granted at install; any other backend needs the user's OK.
      // permissions.request must run before the first await to keep the click's user gesture.
      // Remember the URL first: on some platforms the prompt closes the popup.
      chrome.storage.local.set({ apiUrl: backend.base });
      if (!backend.local && !(await chrome.permissions.request({ origins: [backend.permission] }))) {
        throw new Error(`CareerAgent needs permission to reach ${backend.base}.`);
      }
      const response = await call(backend.base, '/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      if (!response.ok) throw new Error('Invalid username or password');
      const data = await response.json();
      await chrome.storage.local.set({ token: data.token, apiUrl: backend.base, username });
      showView('action', username);
    } catch (err) {
      showStatus(err.message || 'Failed to log in', 'error');
    } finally {
      loginBtn.disabled = false;
      loginBtn.textContent = 'Log In & Sync';
    }
  });

  processBtn.addEventListener('click', async () => {
    const { token, apiUrl } = await chrome.storage.local.get(['token', 'apiUrl']);
    if (!token) {
      showView('login');
      return showStatus('Session expired. Please log in again.', 'error');
    }
    if (jobQueue.length === 0) return;

    const batch = [...jobQueue];
    processBtn.disabled = true;
    try {
      const response = await call(apiUrl, '/api/jobs/extension/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          jobs: batch.map(({ url, page_title, title, company, description }) => ({ url, page_title, title, company, description })),
        }),
      });
      if (response.status === 401) {
        await chrome.storage.local.remove(['token']);
        showView('login');
        throw new Error('Session expired. Please log in again.');
      }
      if (!response.ok) throw new Error(`CareerAgent at ${apiUrl} returned an error (${response.status}).`);

      const { processedJobs = [] } = await chrome.storage.local.get('processedJobs');
      const sentIds = new Set(batch.map((j) => j.id));
      jobQueue = jobQueue.filter((j) => !sentIds.has(j.id));
      await chrome.storage.local.set({ jobQueue, processedJobs: [...new Set([...processedJobs, ...batch.map((j) => j.url)])] });
      renderQueue();
      showStatus(`Sent ${batch.length} job(s) to CareerAgent. They'll appear on your board once scored.`, 'success');
    } catch (err) {
      console.error('CareerAgent: failed to send batch', err);
      processBtn.disabled = jobQueue.length === 0;
      showStatus(err.message, 'error');
    }
  });

  $('logoutBtn').addEventListener('click', () => {
    chrome.storage.local.remove(['token', 'username', 'jobQueue'], () => {
      jobQueue = [];
      showView('login');
    });
  });
});
