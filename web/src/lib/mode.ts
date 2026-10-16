/**
 * Build-time app mode. 'saas' (default) talks to the hosted account API;
 * 'selfhosted' talks to the local FastAPI backend with a bearer token.
 * Vite replaces import.meta.env.VITE_APP_MODE with a literal, so the other
 * mode's code tree-shakes out of the bundle.
 */
export const APP_MODE: 'saas' | 'selfhosted' =
  import.meta.env.VITE_APP_MODE === 'selfhosted' ? 'selfhosted' : 'saas';

export const IS_SELFHOSTED = APP_MODE === 'selfhosted';
