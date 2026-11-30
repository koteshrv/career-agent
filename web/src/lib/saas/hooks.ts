import useSWR from 'swr';
import { useAuth } from '../../context/AuthContext';
import { saas } from './client';
import { EXTENSION_INSTALL_URL, setConfiguredExtensionId } from '../extensionBridge';
import { CREDIT_WEIGHTS, PLAN_CREDITS } from './limits';
import type { PlanId } from './types';

const once = { shouldRetryOnError: false, revalidateOnFocus: false } as const;

/**
 * Signed-in account data from routes an older API does not have. `data` stays undefined on a 404 (or any
 * error), and every caller hides its feature until there is data, so the page looks as it did before.
 */
const useAccount = <T>(key: string, fetch: () => Promise<T>, options: object = {}) => useSWR<T>(useAuth().session ? key : null, fetch, { ...once, ...options });

/** The plans the API sells; undefined while loading or on an older API (404). Public, so not gated on a session. */
const usePlansResponse = () => useSWR('v1/billing/plans', () => saas().listPlans(), { ...once, revalidateIfStale: false, revalidateOnReconnect: false });
export const usePlanCatalogue = () => {
  const r = usePlansResponse();
  return { ...r, data: r.data?.plans };
};
/**
 * Each plan's AI credits a month, from the API; while it loads, or from an older API without them, the plan defaults
 * (Free from its `free_credits` when it sends that). The Pro pass's number is the API's.
 */
export const usePlanCredits = (): Record<PlanId, number> => {
  const d = usePlansResponse().data;
  // The API now lists free and pro only; Plus and legacy Basic passes bought earlier have their own pool, which the session's usage carries.
  return { ...PLAN_CREDITS, free: d?.free_credits ?? PLAN_CREDITS.free, ...d?.credits, basic: d?.credits?.pro ?? PLAN_CREDITS.basic };
};
/** What one call of each kind spends. */
export const useCreditWeights = () => usePlansResponse().data?.weights ?? CREDIT_WEIGHTS;

/** GET /v1/pricing; undefined while loading or when the API fails (callers then show no number of their own). */
export const usePricing = () => useSWR('v1/pricing', () => saas().getPricing(), { ...once, revalidateIfStale: false, revalidateOnReconnect: false });

export const useResumes = () => useAccount('v1/resumes', () => saas().listResumes());
export const useDocuments = () => useAccount('v1/documents', () => saas().listDocuments());
export const useAiUsage = () => useAccount('v1/ai/usage', () => saas().aiUsage());
export const usePushKey = () => useAccount('v1/push/key', () => saas().pushKey());
export const useServerProfile = () => useAccount('v1/profile', () => saas().getProfile());
// Every followable company on the page mounts this; a minute of sharing stops a request per click (changes go through mutate()).
export const useFollows = () => useAccount('v1/follows', () => saas().listFollows(), { dedupingInterval: 60_000 });
// The bell: the unread count is polled once a minute (and when the tab comes back); the list loads when the panel opens.
export const useUnreadNotifications = () => useAccount('v1/notifications/unread', () => saas().notificationsUnread(), { refreshInterval: 60_000, revalidateOnFocus: true, dedupingInterval: 10_000 });
export const useNotifications = (enabled: boolean) => useSWR(useAuth().session && enabled ? 'v1/notifications' : null, () => saas().listNotifications(), { ...once, revalidateOnFocus: false });
export const useSearchAlerts = () => useAccount('v1/search-alerts', () => saas().listSearchAlerts());
/** `poll`: while waiting for the user to tap Start in Telegram; it stops once the chat is linked. */
export const useTelegramStatus = (poll = false) =>
  useSWR(useAuth().session ? 'v1/telegram/link' : null, () => saas().telegramStatus(), {
    ...once, refreshInterval: poll ? (d) => (d?.linked ? 0 : 3000) : 0,
  });

/** GET /v1/config, once per page load. It also points the extension bridge at the configured id. */
export const usePublicConfig = () =>
  useSWR('v1/config', async () => {
    const c = await saas().publicConfig();
    if (c?.extension?.id) setConfiguredExtensionId(c.extension.id);
    return c;
  }, { ...once, dedupingInterval: 5 * 60_000 });
/** The Chrome Web Store listing. */
export const useExtensionInstallUrl = (): string => usePublicConfig().data?.extension.storeUrl || EXTENSION_INSTALL_URL;
