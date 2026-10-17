/**
 * SaasClient backed by the local FastAPI backend. Installed through
 * setSaasClient() in selfhosted builds (same seam as the VITE_SAAS_MOCK mock),
 * so every page's entitlement/credit gating passes with zero changes:
 * the local user is always a signed-in 'pro' account with unlimited credits.
 * Billing has no meaning locally, so those methods throw ApiError(404).
 */
import { ApiError, type SaasClient } from '../saas/client';
import type { Feature, Session } from '../saas/types';
import { clearToken, getToken, ndjson, post, postForm } from './client';

const ALL_FEATURES: Feature[] = ['ai_evaluate', 'ai_drafts', 'ai_resume_import', 'ai_tailor'];
const UNLIMITED = Number.MAX_SAFE_INTEGER;

function localSession(): Session {
  return {
    user: {
      id: 'local',
      email: 'admin@localhost',
      name: 'Local Admin',
      avatarUrl: null,
      emailVerified: true,
      createdAt: new Date(0).toISOString(),
    },
    subscription: {
      plan: 'pro',
      status: 'active',
      interval: null,
      currency: null,
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
      provider: null,
    },
    usage: { creditsIncluded: UNLIMITED, creditsUsed: 0, resetsAt: null },
    entitlements: ALL_FEATURES,
  };
}

const noBilling = (): never => { throw new ApiError(404, 'Billing is not available on a self-hosted instance.'); };
const hostedOnly = (): never => { throw new ApiError(404, 'This needs a hosted CareerAgent account.'); };

export const selfhostedSaasAdapter: SaasClient = {
  // Signed in = we hold a bearer token; LocalSignIn handles acquiring one.
  getSession: async () => (getToken() ? localSession() : null),
  signInWithEmail: async () => { throw new ApiError(404, 'Use the local username/password sign-in.'); },
  verifyEmailCode: async () => { throw new ApiError(404, 'Use the local username/password sign-in.'); },
  oauthUrl: () => '/signin',
  signOut: async () => { clearToken(); },

  createCheckout: noBilling,
  confirmCheckout: noBilling,
  cancelSubscription: noBilling,
  resumeSubscription: noBilling,
  listInvoices: noBilling,
  deleteAccount: noBilling,

  // Hosted-account features. A local instance keeps its profile in Settings and scores into its own DB.
  getProfile: async () => ({ profile: null }),
  putProfile: hostedOnly,
  listMatches: async () => ({ matches: [] }),
  createNodeToken: hostedOnly,
  listNodeTokens: hostedOnly,
  revokeNodeToken: hostedOnly,

  // Kicks off the backend's background evaluation; results land in the jobs DB,
  // not in this response. ponytail: callers expecting inline scores wait for P2's
  // server-backed pipeline source.
  evaluate: async ({ jobs }) => {
    await post('/api/jobs/bulk-evaluate', { ids: jobs.map((j) => Number(j.id)) });
    return { results: [], creditsLeft: UNLIMITED };
  },

  // Collect the NDJSON generation stream into the single text the SaaS
  // contract promises.
  draft: async ({ kind, job, question }) => {
    const description = kind === 'answer' && question
      ? `${job.description || ''}\n\nApplication question to answer:\n${question}`
      : job.description || '';
    let text = '';
    let error: string | null = null;
    await ndjson('/api/generate/on-demand', {
      company: job.company,
      title: job.title,
      description,
      type: 'cover_letter',
    }, (msg) => {
      if (msg.status === 'success' && msg.data) {
        text = msg.data.cover_letter || msg.data.content || msg.data.tailored_resume || '';
      } else if (msg.status === 'error') {
        error = msg.message || 'Generation failed';
      }
    });
    if (error) throw new ApiError(502, error);
    if (!text) throw new ApiError(502, 'The model returned no content.');
    return { kind, text, creditsLeft: UNLIMITED };
  },

  resumeImport: async ({ resumeText }) => {
    const form = new FormData();
    form.append('file', new File([resumeText], 'resume.txt', { type: 'text/plain' }));
    await postForm<{ status: string; target_roles: string[] }>('/api/onboarding/upload-resume', form);
    // The local endpoint stores the resume server-side (Settings.resume_text)
    // and extracts target roles; it does not return a structured profile.
    // ponytail: empty profile keeps the contract; wire a real extractor in P2.
    return {
      profile: {
        firstName: '', lastName: '', email: '', phone: '', location: '',
        linkedinUrl: '', githubUrl: '', portfolioUrl: '',
        headline: '', summary: '', skills: [], keyAccomplishments: [],
        experiences: [], education: [],
      },
      creditsLeft: UNLIMITED,
    };
  },
};
