import { bridgeKeyFromHash } from './selfhostAi';

/**
 * One-shot read of `#bridge_key=<key>` (the link bridge/bridge.mjs prints): the fragment is cleared from the address bar
 * and the history entry at once (history.replaceState), and the key is kept only here until the AI form saves it.
 * Never logged, never put in storage. Called from state initialisers, which React may run twice: the second call gets
 * the same key from memory.
 */
let held: string | null = null;

export function takeBridgeKey(): string | null {
  if (typeof window === 'undefined') return held;
  if (window.location.hash.startsWith('#bridge_key=')) {
    held = bridgeKeyFromHash(window.location.hash) ?? held;
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}#sh-ai`);
  }
  return held;
}

export const forgetBridgeKey = () => { held = null; };
