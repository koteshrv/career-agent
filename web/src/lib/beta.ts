/** Free during the beta, and always in the self-hosted build: hides prices, plan names, credits and upgrade prompts. Flip to false to restore paid-plan UI.
 * Read inline, not from ./mode: scripts/build-content.mjs imports this file under plain Node, where `import.meta.env` is undefined. */
export const BETA_FREE = import.meta.env?.VITE_APP_MODE === 'selfhosted';
