const KEY = 'careeragent-selfhost-setup-done';
/** The user finished or skipped the setup wizard in this browser: `/` goes to Jobs even while the server is still empty. */
export const setupDone = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };
export const markSetupDone = () => { try { localStorage.setItem(KEY, '1'); } catch { /* storage blocked: the wizard shows again */ } };
