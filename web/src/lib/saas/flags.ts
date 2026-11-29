import { useEntitlement } from '../../context/AuthContext';
import { BETA_FREE } from '../beta';
import type { Feature } from './types';

export type AiGate = 'ok' | 'loading' | 'signin' | 'upgrade' | 'empty';

/** Where the user stands for one AI feature. Use it to guard handlers that a gated button does not cover (Enter-to-submit). */
export function useAiGate(feature: Feature): AiGate {
  const { allowed, signedIn, loading, creditsLeft } = useEntitlement(feature);
  if (loading) return 'loading';
  if (!signedIn) return 'signin';
  if (!allowed) return 'upgrade';
  return BETA_FREE || creditsLeft > 0 ? 'ok' : 'empty';
}
