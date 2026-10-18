import { saas } from './saas/client';
import { pushServerProfile } from './serverProfile';

/** Web push for new matches. The service worker (public/sw.js) shows them; main.tsx registers it. */
export const pushSupported = () => typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

const registration = () => navigator.serviceWorker.register('/sw.js'); // the existing one when already registered

/** VAPID keys travel as base64url; PushManager wants the raw bytes. */
function keyBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const b64 = (b64url + '='.repeat((4 - (b64url.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  const reg = await navigator.serviceWorker.getRegistration();
  return (await reg?.pushManager.getSubscription()) ?? null;
}

/** Asks for permission (call it from a click), subscribes this browser and tells the API. Returns the permission. */
export async function enablePush(publicKey: string): Promise<NotificationPermission> {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return permission;
  const reg = await registration();
  await navigator.serviceWorker.ready;
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) }));
  const { endpoint, keys } = sub.toJSON();
  if (!endpoint || !keys?.p256dh || !keys?.auth) throw new Error('This browser returned an incomplete push subscription.');
  await saas().pushSubscribe({ endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } });
  await pushServerProfile({ push_enabled: true }).catch(() => undefined); // the subscription is what delivers; the flag is bookkeeping
  return permission;
}

export async function disablePush(): Promise<void> {
  const sub = await currentSubscription();
  if (sub) {
    await saas().pushUnsubscribe(sub.endpoint).catch(() => undefined);
    await sub.unsubscribe();
  }
  await pushServerProfile({ push_enabled: false }).catch(() => undefined);
}
