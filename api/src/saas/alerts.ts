import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { pool } from '../db';
import { accountFor, entitlementsFor } from './credits';
import { DEFAULT_MIN_SCORE, type Profile } from './profile';
import { stage1, cronAuthorized, withRunLock, type Candidate } from './matching';
import { matchesUrl, matchPushText, pushToUser, type NewMatch } from './push';
import { sendFollowAlerts, sendInstantAlerts, type AlertJob } from './telegram';
import { recordCron, setCronStage, noteCronError, isTimeout } from '../cronRuns';
import { type AlertGroup, sinceFor, TICK_JOB_LIMIT } from './followAlerts';
import { newJobsSince, type Source } from './follows';
import { notifyMatchAlert } from './notifications';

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
  setCronStage('alerts.select_users');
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
       AND (
         (COALESCE((p.profile->>'telegram_instant')::boolean, true) = true
          AND EXISTS (SELECT 1 FROM telegram_links t WHERE t.user_id = p.user_id AND t.blocked_at IS NULL))
         OR (COALESCE((p.profile->>'push_enabled')::boolean, false) = true
             AND EXISTS (SELECT 1 FROM push_subscriptions ps WHERE ps.user_id = p.user_id))
         OR p.last_alert_at IS NULL
         OR p.last_alert_at < now() - interval '2 hours'
       )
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
      setCronStage('alerts.stage1');
      const s1 = await stage1(row.user_id, profile, { limit: 100, unscored: false, minScore, background: true }, log);

      const since = row.last_alert_at ? new Date(row.last_alert_at) : new Date(Date.now() - 24 * 3600 * 1000);

      let toAlert: Candidate[] = [];
      if (s1.jobs.length > 0) {
        const candidateIds = s1.jobs.map((j) => j.id);
        setCronStage('alerts.fresh_jobs');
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
        setCronStage('alerts.send');
        alerted++;
        totalJobs += toAlert.length;
        const n = toAlert.length;
        await notifyMatchAlert(row.user_id, { title: `${n} new match${n === 1 ? '' : 'es'}`, body: matchPushText(toAlert.map((c) => ({ company: c.company ?? '', title: c.title ?? '', score: c.score ?? c.match })), minScore), link: '/matches' }, log);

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
      noteCronError(err);
      log.error({ err, userId: row.user_id }, 'Alerts pass failed for a user');
    }
  }

  log.info({ users, alerted, jobs: totalJobs }, 'Alerts run finished');
  return { users, alerted, jobs: totalJobs };
}

interface FollowRow { user_id: string; id: string; kind: 'company' | 'search'; label: string; key: string | null; params: Record<string, unknown> | null; last_checked_at: Date }
const MAX_FOLLOW_ROWS = 5000; // ponytail: 10 follows + 5 searches per Pro user; page this if Pro outgrows a few hundred users

/**
 * Follow / saved-search push (Pro, Telegram). Reads only rows with push on whose user has an unblocked Telegram link,
 * then per row only the jobs created after its last_checked_at watermark (minus a short overlap, see sinceFor), through
 * the created_at / company indexes: never the whole table. Per user the groups share the Telegram caps and the
 * telegram_alerts dedupe (sendFollowAlerts). A watermark moves to the time this pass started only for groups that were
 * fully delivered (or had nothing), so a capped or failed send is retried next tick without re-alerting what went out.
 * Runs inside the same lock and cron route as runAlerts.
 */
export async function runFollowAlerts(log: FastifyBaseLogger): Promise<{ users: number; groups: number; jobs: number }> {
  const startedAt = new Date();
  setCronStage('alerts.follow_select');
  const { rows } = await pool.query<FollowRow>(
    `SELECT * FROM (
       SELECT f.user_id, f.id::text, 'company' AS kind, f.company_name AS label, f.company_key AS key, NULL::jsonb AS params, f.last_checked_at
       FROM followed_companies f WHERE f.push
       UNION ALL
       SELECT a.user_id, a.id::text, 'search', COALESCE(a.name, 'Saved search'), NULL, a.params, a.last_checked_at
       FROM search_alerts a WHERE a.push
     ) r
     WHERE EXISTS (SELECT 1 FROM users u WHERE u.id = r.user_id AND u.deleted_at IS NULL)
       AND EXISTS (SELECT 1 FROM telegram_links t WHERE t.user_id = r.user_id AND t.blocked_at IS NULL)
     ORDER BY user_id, kind, last_checked_at LIMIT ${MAX_FOLLOW_ROWS}`
  );
  const byUser = new Map<string, FollowRow[]>();
  for (const r of rows) byUser.set(r.user_id, [...(byUser.get(r.user_id) ?? []), r]);

  let users = 0, groups = 0, jobs = 0;
  for (const [userId, sources] of byUser) {
    try {
      if (!entitlementsFor((await accountFor(userId)).plan).includes('instant_alerts')) continue;
      users++;
      const built: AlertGroup[] = [];
      for (const r of sources) {
        const src: Source = r.kind === 'company' ? { kind: 'company', key: r.key! } : { kind: 'search', params: r.params ?? {} };
        try {
          built.push({ id: r.id, kind: r.kind, label: r.label, jobs: await newJobsSince(src, sinceFor(new Date(r.last_checked_at), startedAt), TICK_JOB_LIMIT) });
        } catch (err) {
          noteCronError(err);
          setCronStage('alerts.follow_lookup');
          log.warn({ err, userId, kind: r.kind }, 'Follow alert lookup failed'); // this source keeps its watermark
        }
      }
      const done = await sendFollowAlerts(userId, built, log);
      for (const g of built) if (g.jobs.length && done.has(g.id)) { groups++; jobs += g.jobs.length; }
      for (const [kind, table] of [['company', 'followed_companies'], ['search', 'search_alerts']] as const) {
        const ids = built.filter((g) => g.kind === kind && done.has(g.id)).map((g) => g.id);
        if (ids.length) await pool.query(`UPDATE ${table} SET last_checked_at = $2 WHERE user_id = $1 AND id = ANY($3::uuid[])`, [userId, startedAt, ids]);
      }
    } catch (err) {
      noteCronError(err);
      log.error({ err, userId }, 'Follow alerts pass failed for a user');
    }
  }
  log.info({ users, groups, jobs }, 'Follow alerts run finished');
  return { users, groups, jobs };
}

export const runAlertsLocked = (log: FastifyBaseLogger) =>
  withRunLock(ALERTS_LOCK, () => recordCron('alerts', async () => ({ ...(await runAlerts(log)), follow: await runFollowAlerts(log).catch((err) => { noteCronError(err); log.error({ err }, 'Follow alerts failed'); return null; }) })));

export async function alertsRoutes(app: FastifyInstance) {
  await app.register(async (cron) => {
    cron.removeAllContentTypeParsers();
    cron.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

    cron.post('/v1/cron/alerts', async (request, reply) => {
      if (!cronAuthorized(request, reply)) return reply;
      let result;
      try { result = await runAlertsLocked(request.log); }
      catch (err) { if (isTimeout(err)) return { skipped: 'DB busy' }; throw err; }
      if (!result) return reply.code(409).send({ error: 'An alerts run is already in progress.', code: 'conflict' });
      return result;
    });
  });
}
