/** The self-hosted build (VITE_APP_MODE=selfhosted): one local user, no sign-in, billing or marketing. A build-time constant, so hosted-only code folds away. */
export const SELFHOST = import.meta.env.VITE_APP_MODE === 'selfhosted';
export const HOSTED = !SELFHOST;
