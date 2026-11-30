import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { confirmDialog } from '../components/ui/confirm';
import { Page } from '../components/ui/page';
import { Button } from '../components/ui/button';
import { Field, Input, Select } from '../components/ui/field';
import { PageSkeleton } from '../components/ui/skeleton';
import { useToast } from '../components/ui/toast';
import {
  adminDeleteUser, adminGrantCredits, adminGrantPass, adminRevokePass, adminUser, adminUserAiRequests, type AdminUserDetail, type AiRequestRow,
  adminUploads, adminFileUrl, signupSource,
} from './api';
import { Activity } from './AdminActivity';
import { Err, Pill, Table, Td, errText, num, useLoad, when } from './AdminKit';
import { NotFound } from './NotFound';

const TABS = [['activity', 'Activity'], ['ai', 'AI requests'], ['payments', 'Payments'], ['referrals', 'Referrals'], ['uploads', 'Uploads']] as const;
type Tab = (typeof TABS)[number][0];

/** /users/:id under /admin/: one user, a full page (the Users list keeps its filters in its URL, so Back restores them). */
/** 'Pro pass (referral|admin grant) until <date>' for a granted pass; other providers keep "<provider> until <date>". */
function passLabel(sub: AdminUserDetail['subscription'], source: AdminUserDetail['pass_source']) {
  if (sub.plan === 'free') return '-';
  const until = when(sub.currentPeriodEnd);
  if ((sub.provider as string | null) === 'admin' || source) return `Pro pass (${source === 'referral' ? 'referral' : source === 'other' ? 'other' : 'admin grant'}) until ${until}`;
  return `${sub.provider ?? ''} until ${until}`;
}

export function AdminUserPage() {
  const { id = '' } = useParams();
  const nav = useNavigate();
  const { data: d, error, reload } = useLoad(() => adminUser(id), [id]);
  if (error && !d) return /not found|404/i.test(error) ? <NotFound /> : <Page width="wide" footer={false}><Back /><Err>{error}</Err></Page>;
  if (!d) return <PageSkeleton label="Loading user" />;
  return <Detail d={d} reload={reload} onDeleted={() => nav('/users', { replace: true })} />;
}

const Back = () => <a href="/admin/users" onClick={(e) => { if (history.length > 1) { e.preventDefault(); history.back(); } }} className="text-sm underline underline-offset-4">&larr; Users</a>;

function Detail({ d, reload, onDeleted }: { d: AdminUserDetail; reload: () => void; onDeleted: () => void }) {
  const toast = useToast();
  const { user, subscription: sub, usage } = d;
  const [tab, setTab] = useState<Tab>('activity');
  const [amount, setAmount] = useState('10');
  const [reason, setReason] = useState('');
  const [plan, setPlan] = useState<'basic' | 'pro'>('pro');
  const [days, setDays] = useState('30');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const act = async (name: string, fn: () => Promise<unknown>, done: string) => {
    setBusy(name);
    setError(null);
    try { await fn(); toast(done, 'success'); reload(); } catch (e) { setError(errText(e)); } finally { setBusy(null); }
  };
  const t = d.tokens_30d;

  return (
    <Page width="wide" footer={false}>
      <div className="space-y-5 text-sm">
        <header className="space-y-1">
          <Back />
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="break-all text-2xl font-semibold tracking-tight text-foreground">{user.email}</h1>
            <Pill tone={sub.plan === 'free' ? 'muted' : 'ok'}>{sub.plan}</Pill>
            {(d.admin_passes?.length ?? 0) > 0 && <Pill>pass</Pill>}
            {user.is_admin && <Pill>admin</Pill>}
            {user.deleted_at && <Pill tone="bad">deleted</Pill>}
          </div>
          <p className="break-all font-mono text-xs text-muted-foreground">{user.id}</p>
        </header>

        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-md border border-border p-3 sm:grid-cols-3 lg:grid-cols-5">
          {([
            ['Plan', sub.plan],
            ['Pass', passLabel(sub, d.pass_source)],
            ['Credits', usage.credits ? `${usage.credits.used} / ${usage.credits.limit} (+${usage.credits.bonus ?? 0} bonus)` : '-'],
            ['Resumes', d.resumes],
            ['Tokens, 30 days', t ? `${num(t.tokens_in)} in / ${num(t.tokens_out)} out / ${num(t.thought_tokens)} thought (${t.requests} req)` : '-'],
            ['Joined', when(user.created_at)],
            ['Last sign-in', when(d.last_sign_in)],
            ['Last seen', when(d.last_seen)],
            ['Profile', d.profile.exists ? `saved ${when(d.profile.updated_at)}` : 'none'],
            ['Verified', user.email_verified ? 'yes' : 'no'],
            ['Signed up from', signupSource(user) + (user.signup_landing ? ` · landed on ${user.signup_landing}` : '')],
          ] as [string, React.ReactNode][]).map(([k, v]) => (
            <div key={k} className="min-w-0"><dt className="text-xs text-muted-foreground">{k}</dt><dd className="break-words text-foreground">{v}</dd></div>
          ))}
        </dl>

        {d.ranking && (
          <section className="rounded-md border border-border p-3">
            <h2 className="mb-1.5 font-semibold">Ranking</h2>
            {d.ranking.list ? (
              <p className="text-sm">
                <Pill tone={d.ranking.list.state === 'ready' ? 'ok' : d.ranking.list.state === 'failed' ? 'bad' : 'muted'}>{d.ranking.list.state}</Pill>{' '}
                {num(d.ranking.list.ranked)} ranked{d.ranking.list.current ? '' : ' (profile changed, rebuilding)'}, built {when(d.ranking.list.finished_at)}
                {d.ranking.list.started_at && d.ranking.list.finished_at ? ` in ${Math.max(1, Math.round((Date.parse(d.ranking.list.finished_at) - Date.parse(d.ranking.list.started_at)) / 1000))}s` : ''}
                {d.ranking.list.error ? `, error ${d.ranking.list.error}` : ''}. Last seen {when(d.ranking.list.last_seen_at)}.
              </p>
            ) : <p className="text-sm text-muted-foreground">No stored list (no profile yet).</p>}
            {d.ranking.countries.length > 0 && (
              <div className="mt-2">
                <Table head={['Country', 'State', 'Ranked', 'Scanned', 'Asked', 'Built', 'Attempts']}>
                  {d.ranking.countries.map((c) => (
                    <tr key={c.country}><Td>{c.country}</Td><Td>{c.state}{c.error ? ` (${c.error})` : ''}</Td><Td className="tabular-nums">{num(c.ranked)}</Td>
                      <Td className="tabular-nums">{num(c.scanned)}{c.total_estimate ? ` of ~${num(c.total_estimate)}` : ''}</Td><Td>{when(c.created_at)}</Td><Td>{when(c.finished_at)}</Td><Td className="tabular-nums">{c.attempts}</Td></tr>
                  ))}
                </Table>
              </div>
            )}
          </section>
        )}

        <Err>{error}</Err>

        <section className="grid gap-4 md:grid-cols-2">
          <form className="space-y-2 rounded-md border border-border p-3" onSubmit={(e) => {
            e.preventDefault();
            void act('credits', () => adminGrantCredits(user.id, Number(amount), reason), `Granted ${amount} credits`);
          }}>
            <h2 className="font-semibold">Grant credits</h2>
            <Field label="Credits (multiples of 0.25)"><Input type="number" min="0.25" step="0.25" required value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
            <Field label="Reason"><Input required maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
            <Button type="submit" size="sm" variant="primary" loading={busy === 'credits'}>Grant</Button>
          </form>
          <form className="space-y-2 rounded-md border border-border p-3" onSubmit={(e) => {
            e.preventDefault();
            void act('pass', () => adminGrantPass(user.id, plan, Number(days)), `Granted ${days} days of ${plan}`);
          }}>
            <h2 className="font-semibold">Grant or extend a pass</h2>
            <Field label="Plan"><Select value={plan} onChange={(e) => setPlan(e.target.value as 'basic' | 'pro')}><option value="pro">Pro (₹149 pass, 200 credits)</option></Select></Field>
            <Field label="Days"><Input type="number" min="1" max="3650" step="1" required value={days} onChange={(e) => setDays(e.target.value)} /></Field>
            <Button type="submit" size="sm" variant="primary" loading={busy === 'pass'}>Grant pass</Button>
          </form>
        </section>

        {(d.admin_passes?.length ?? 0) > 0 && (
          <section>
            <h2 className="mb-1.5 font-semibold">Granted passes</h2>
            <Table head={['Plan', 'Ends', '']}>
              {d.admin_passes!.map((p) => (
                <tr key={p.id}>
                  <Td>{p.plan}</Td><Td>{when(p.current_period_end)}</Td>
                  <Td><Button size="sm" variant="danger" loading={busy === p.id} onClick={async () => { if (await confirmDialog(`End this ${p.plan} pass now?`, 'End pass')) void act(p.id, () => adminRevokePass(user.id, p.id), 'Pass ended'); }}>Revoke</Button></Td>
                </tr>
              ))}
            </Table>
          </section>
        )}

        <nav aria-label="User sections" className="flex gap-1 overflow-x-auto border-b border-border pb-1 [scrollbar-width:none]">
          {TABS.map(([id, label]) => (
            <button key={id} type="button" aria-current={id === tab ? 'page' : undefined} onClick={() => setTab(id)}
              className={`inline-flex h-8 shrink-0 cursor-pointer items-center rounded-xs px-3 text-sm font-medium transition-colors ${id === tab ? 'bg-foreground text-background' : 'text-muted-foreground hover:bg-muted hover:text-foreground'}`}>
              {label}
            </button>
          ))}
        </nav>

        {tab === 'activity' && <Activity userId={user.id} />}
        {tab === 'referrals' && <Activity userId={user.id} initialTypes={['referral']} />}
        {tab === 'uploads' && <Uploads userId={user.id} />}
        {tab === 'ai' && <AiRequests userId={user.id} />}
        {tab === 'payments' && (
          <section className="space-y-4">
            <div>
              <h2 className="mb-1.5 font-semibold">Invoices</h2>
              <Table head={['Date', 'Provider', 'Amount', 'Status']}>
                {d.invoices.map((i) => <tr key={i.id}><Td>{when(i.issued_at)}</Td><Td>{i.provider}</Td><Td className="tabular-nums">{i.currency} {i.amount}</Td><Td>{i.status}</Td></tr>)}
              </Table>
              {d.invoices.length === 0 && <p className="mt-1 text-muted-foreground">None.</p>}
            </div>
            <div>
              <h2 className="mb-1.5 font-semibold">Bonus credits</h2>
              <Table head={['Credits', 'Used', 'Reason', 'Expires']}>
                {d.bonus_credits.map((b, i) => <tr key={i}><Td className="tabular-nums">{b.quarters / 4}</Td><Td className="tabular-nums">{b.used_quarters / 4}</Td><Td>{b.reason}</Td><Td>{when(b.expires_at)}</Td></tr>)}
              </Table>
              {d.bonus_credits.length === 0 && <p className="mt-1 text-muted-foreground">None.</p>}
            </div>
          </section>
        )}

        <section className="rounded-md border border-destructive/40 p-3">
          <h2 className="font-semibold text-destructive">Delete account</h2>
          <p className="mt-1 text-muted-foreground">Cancels subscriptions and ends access now; data is erased after the grace period. Type <span className="font-mono text-foreground">{user.email}</span> to confirm.</p>
          {user.is_admin ? <p className="mt-2 text-muted-foreground">An admin account cannot be deleted here.</p> : (
            <form className="mt-2 flex flex-col gap-2 sm:flex-row" onSubmit={(e) => {
              e.preventDefault();
              void act('delete', async () => { await adminDeleteUser(user.id, confirm); onDeleted(); }, 'Account deleted');
            }}>
              <Input aria-label="Type the email to confirm" autoComplete="off" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
              <Button type="submit" variant="danger" disabled={confirm.trim().toLowerCase() !== user.email} loading={busy === 'delete'}>Delete</Button>
            </form>
          )}
        </section>
      </div>
    </Page>
  );
}

const FEATURES = ['ai_evaluate', 'ai_drafts', 'ai_resume_import', 'ai_tailor', 'autofill_map', 'draft_answer', 'background_match'];
const ms = (n: number | null) => (n == null ? '-' : n >= 1000 ? `${(n / 1000).toFixed(1)} s` : `${n} ms`);

function AiRequests({ userId }: { userId: string }) {
  const [status, setStatus] = useState('');
  const [feature, setFeature] = useState('');
  const [rows, setRows] = useState<AiRequestRow[]>([]);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const load = async (offset: number) => {
    setBusy(true); setError(null);
    try {
      const p = await adminUserAiRequests(userId, { status, feature }, offset);
      setRows((cur) => (offset ? [...cur, ...p.requests] : p.requests));
      setMore(p.has_more);
    } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load(0); }, [userId, status, feature]);
  return (
    <section className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <Select aria-label="Status" className="w-40" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Any status</option><option value="ok">ok</option><option value="upstream_error">upstream_error</option><option value="bad_output">bad_output</option>
        </Select>
        <Select aria-label="Feature" className="w-44" value={feature} onChange={(e) => setFeature(e.target.value)}>
          <option value="">Any feature</option>{FEATURES.map((f) => <option key={f} value={f}>{f}</option>)}
        </Select>
      </div>
      <Err>{error}</Err>
      <Table head={['When', 'Feature', 'Model', 'Credits', 'Tokens in', 'Tokens out', 'Thought', 'Latency', 'Attempts', 'Status']}>
        {rows.map((r, i) => (
          <tr key={i}>
            <Td>{when(r.created_at)}</Td><Td>{r.feature_label ?? r.feature}</Td><Td>{r.model ?? '-'}</Td>
            <Td className="tabular-nums">{r.credits_q != null ? r.credits_q / 4 : r.credits}</Td>
            <Td className="tabular-nums">{num(r.tokens_in)}</Td><Td className="tabular-nums">{num(r.tokens_out)}</Td><Td className="tabular-nums">{num(r.thought_tokens)}</Td>
            <Td className="tabular-nums">{ms(r.latency_ms)}</Td>
            <Td><span title={r.models_tried ?? undefined}>{r.models_tried ?? r.attempts ?? '-'}</span></Td>
            <Td>{r.status}{r.error_code ? ` (${r.error_code})` : ''}</Td>
          </tr>
        ))}
      </Table>
      {!busy && !error && rows.length === 0 && <p className="text-muted-foreground">None.</p>}
      {more && <Button size="sm" loading={busy} onClick={() => load(rows.length)}>Load more</Button>}
    </section>
  );
}

/** Everything the user put in, as plain text (React escapes it), flagged when it looks like script, prompt injection or shell. */
function Uploads({ userId }: { userId: string }) {
  const { data, error } = useLoad(() => adminUploads(userId));
  if (error) return <Err>{error}</Err>;
  if (!data) return <p className="text-muted-foreground">Loading...</p>;
  const flags = (f: string[]) => f.map((x) => <Pill key={x} tone="bad">{x}</Pill>);
  return (
    <section className="space-y-5">
      <div>
        <h2 className="mb-1.5 font-semibold">Resumes ({data.resumes.length})</h2>
        {data.resumes.length === 0 && <p className="text-muted-foreground">None.</p>}
        {data.resumes.map((r) => (
          <details key={r.id} className="mb-2 rounded-md border border-border p-2" open={r.flags.length > 0}>
            <summary className="cursor-pointer text-sm">
              {r.filename} <span className="text-muted-foreground">· {r.content_type} · {num(r.size)} B · {when(r.created_at)}{r.is_primary ? ' · primary' : ''}</span> {flags(r.flags)}
            </summary>
            <p className="mt-1 text-xs"><a className="underline underline-offset-4" href={adminFileUrl(userId, 'resume', r.id)} download>Download original file</a> <span className="font-mono text-muted-foreground">sha256 {r.sha256}</span></p>
            <pre className="mt-1 max-h-80 overflow-auto whitespace-pre-wrap break-words text-xs">{r.text ?? '(no extracted text)'}</pre>
            {(r.text_len ?? 0) > 6000 && <p className="text-xs text-muted-foreground">Showing the first 6000 of {num(r.text_len ?? 0)} characters.</p>}
          </details>
        ))}
      </div>
      <div>
        <h2 className="mb-1.5 font-semibold">Generated documents ({data.documents.length})</h2>
        <Table head={['When', 'Kind', 'File', 'Type', 'Size']}>
          {data.documents.map((d) => <tr key={d.id}><Td>{when(d.created_at)}</Td><Td>{d.kind}</Td><Td className="break-all"><a className="underline underline-offset-4" href={adminFileUrl(userId, 'document', d.id)} download>{d.filename}</a></Td><Td>{d.content_type}</Td><Td className="tabular-nums">{num(d.size)}</Td></tr>)}
        </Table>
      </div>
      <div>
        <h2 className="mb-1.5 font-semibold">Feedback and reports ({data.feedback.length})</h2>
        {data.feedback.map((f) => (
          <div key={f.id} className="mb-2 rounded-md border border-border p-2 text-sm">
            <div className="text-xs text-muted-foreground">{when(f.created_at)} · {f.kind} · {f.status} {flags(f.flags)}</div>
            <pre className="mt-1 whitespace-pre-wrap break-words text-xs">{f.message}</pre>
          </div>
        ))}
        {data.feedback.length === 0 && <p className="text-muted-foreground">None.</p>}
      </div>
    </section>
  );
}
