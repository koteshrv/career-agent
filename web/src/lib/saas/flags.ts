import { useEntitlement } from '../../context/AuthContext';
import type { Feature } from './types';

/**
 * Bring-your-own-key AI. When true, AI actions run through the extension with the user's own provider key and
 * skip the Pro gate (the pre-SaaS behaviour). When false (the SaaS default), every AI action goes through
 * <UpgradeGate> and is metered in Pro credits on the server; BYOK copy is hidden.
 * The BYOK code paths stay in place so this can be flipped back without a revert; a page takes the
 * extension path only when BYOK_ENABLED and an extension actually answered (useExtensionStatus).
 */
// Typed as boolean, not the literal, so both the extension and the server branch stay live code.
export const BYOK_ENABLED: boolean = false;

export type AiGate = 'ok' | 'loading' | 'signin' | 'upgrade' | 'empty';

/** Where the user stands for one AI feature. Use it to guard handlers that a gated button does not cover (Enter-to-submit). */
export function useAiGate(feature: Feature): AiGate {
  const { allowed, signedIn, loading, creditsLeft } = useEntitlement(feature);
  if (BYOK_ENABLED) return 'ok';
  if (loading) return 'loading';
  if (!signedIn) return 'signin';
  if (!allowed) return 'upgrade';
  return creditsLeft > 0 ? 'ok' : 'empty';
}
