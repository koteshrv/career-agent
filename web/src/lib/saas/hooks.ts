import useSWR from 'swr';
import { useAuth } from '../../context/AuthContext';
import { saas } from './client';

const once = { shouldRetryOnError: false, revalidateOnFocus: false } as const;

/**
 * Signed-in account data from routes an older API does not have. `data` stays undefined on a 404 (or any
 * error), and every caller hides its feature until there is data, so the page looks as it did before.
 */
const useAccount = <T>(key: string, fetch: () => Promise<T>) => useSWR<T>(useAuth().session ? key : null, fetch, once);

/** The plans the API sells; undefined while loading or on an older API (404). Public, so not gated on a session. */
const usePlansResponse = () => useSWR('v1/billing/plans', () => saas().listPlans(), once);
export const usePlanCatalogue = () => {
  const r = usePlansResponse();
  return { ...r, data: r.data?.plans };
};
/** Free accounts' monthly AI credits, as an older API reports them; 0 from an API without the allowance (or none listed). */
export const useFreeCredits = () => usePlansResponse().data?.free_credits ?? 0;
/** Each plan's monthly AI allowances; undefined on an older API, which has only credits (useFreeCredits). */
export const useAllowances = () => usePlansResponse().data?.allowances;

export const useResumes = () => useAccount('v1/resumes', () => saas().listResumes());
export const useDocuments = () => useAccount('v1/documents', () => saas().listDocuments());
export const useAiUsage = () => useAccount('v1/ai/usage', () => saas().aiUsage());
export const usePushKey = () => useAccount('v1/push/key', () => saas().pushKey());
