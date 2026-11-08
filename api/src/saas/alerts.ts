import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { pool } from '../db';
import { accountFor, entitlementsFor } from './credits';
import { DEFAULT_MIN_SCORE, type Profile } from './profile';
import { stage1, cronAuthorized, withRunLock, type Candidate } from './matching';
import { matchesUrl, matchPushText, pushToUser, type NewMatch } from './push';
import { sendInstantAlerts, type AlertJob } from './telegram';

export const ALERTS_LOCK = 727278; // matching.ts holds 727275, 727276; digest.ts holds 727277

interface AlertUserRow {
  user_id: string;
  profile: Profile;
  last_alert_at: Date | null;
}

/**
 * Cheap instant alert pass: runs without calling the LLM.
 * For each Pro user with telegram_instant or push enabled, takes stage1() jobs created since the user's last alert,
 * keeps those with match score >= min_score, and sends via Telegram / Web Push (at most 10 jobs per user per run).
 */
export async function runAlerts(log: FastifyBaseLogger): Promise<{ users: number; alerted: number; jobs: number }> {
  const { rows } = await pool.query<AlertUserRow>(
    `SELECT p.user_id, p.profile, p.last_alert_at
     FROM user_profiles p
     JOIN users u ON u.id = p.user_id
     WHERE u.deleted_at IS NULL
       AND (
         COALESCE((p.profile->>'telegram_instant')::boolean, true) = true
         OR COALESCE((p.profile->>'push_enabled')::boolean, false) = true
       )
       AND EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id = p.user_id AND s.status <> 'created')
     ORDER BY p.last_alert_at NULLS FIRST, p.updated_at`
  );

  let users = 0;
  let alerted = 0;
  let totalJobs = 0;

  for (const row of rows) {
    try {
      const account = await accountFor(row.user_id);
      if (!entitlementsFor(account.plan).includes('instant_alerts')) continue;
      users++;

      const profile = row.profile;
      const minScore = profile.min_score ?? DEFAULT_MIN_SCORE;
      const s1 = await stage1(row.user_id, profile, { limit: 100, unscored: false, minScore }, log);

      const since = row.last_alert_at ? new Date(row.last_alert_at) : new Date(Date.now() - 24 * 3600 * 1000);

      let toAlert: Candidate[] = [];
      if (s1.jobs.length > 0) {
        const candidateIds = s1.jobs.map((j) => j.id);
        const { rows: freshJobs } = await pool.query<{ id: string; created_at: Date }>(
          `SELECT id, created_at FROM jobs
           WHERE id = ANY($1::uuid[]) AND created_at > $2 AND status = 'active' AND is_flagged = false
           ORDER BY created_at DESC`,
          [candidateIds, since]
        );

        const candidateMap = new Map(s1.jobs.map((c) => [c.id, c]));
        const freshCandidates: Candidate[] = [];
        for (const f of freshJobs) {
          const c = candidateMap.get(f.id);
          if (c && (c.score ?? c.match) >= minScore) {
            freshCandidates.push(c);
          }
        }
        toAlert = freshCandidates.slice(0, 10);
      }

      if (toAlert.length > 0) {
        alerted++;
        totalJobs += toAlert.length;

        // Send Telegram alert if enabled (default is true)
        if (profile.telegram_instant !== false) {
          const alertJobs: AlertJob[] = toAlert.map((c) => ({
            job_id: c.id,
            title: c.title ?? '',
            company: c.company ?? '',
            location: c.location ?? null,
            score: c.score ?? c.match,
            reason: c.verdict ?? null,
            apply_url: (c.item?.url as string) ?? null,
          }));
          await sendInstantAlerts([{ userId: row.user_id, jobs: alertJobs }], log);
        }

        // Send Web Push notification if enabled
        if (profile.push_enabled) {
          const pushMatches: NewMatch[] = toAlert.map((c) => ({
            company: c.company ?? '',
            title: c.title ?? '',
            score: c.score ?? c.match,
          }));
          const body = matchPushText(pushMatches, minScore);
          await pushToUser(row.user_id, body, matchesUrl(), log);
        }
      }

      await pool.query('UPDATE user_profiles SET last_alert_at = now() WHERE user_id = $1', [row.user_id]);
    } catch (err) {
      log.error({ err, userId: row.user_id }, 'Alerts pass failed for a user');
    }
  }

  log.info({ users, alerted, jobs: totalJobs }, 'Alerts run finished');
  return { users, alerted, jobs: totalJobs };
}

export const runAlertsLocked = (log: FastifyBaseLogger) => withRunLock(ALERTS_LOCK, () => runAlerts(log));

export async function alertsRoutes(app: FastifyInstance) {
  await app.register(async (cron) => {
    cron.removeAllContentTypeParsers();
    cron.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

    cron.post('/v1/cron/alerts', async (request, reply) => {
      if (!cronAuthorized(request, reply)) return reply;
      const result = await runAlertsLocked(request.log);
      if (!result) return reply.code(409).send({ error: 'An alerts run is already in progress.', code: 'conflict' });
      return result;
    });
  });
}
