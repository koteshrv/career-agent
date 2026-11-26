import { useEffect, useRef, useState } from 'react';
import { Plus, Trash2, X, Upload, Sparkles, Lock, ChevronDown } from 'lucide-react';
import { UpgradeGate } from '../components/billing/UpgradeGate';
import { Button } from '../components/ui/button';
import { IconButton } from '../components/ui/icon-button';
import { Chip } from '../components/ui/chip';
import { Field, Input, Textarea, Select } from '../components/ui/field';
import { Page, PageHeader, Section } from '../components/ui/page';
import { useToast } from '../components/ui/toast';
import { flushAccount, getSearchDefaults, getStoredProfile, saveStoredProfile, setSearchDefaults, SYNC_EVENT } from '../lib/profileStorage';
import { pingExtension, sendExtensionMessage, fileToBase64, resumeKindOf, type ResumeMeta, type ResumeKind } from '../lib/extensionBridge';
import type { CandidateProfile, WorkExperience, Education } from '../types/profile';
import { cn } from '../lib/utils';
import { useAuth } from '../context/AuthContext';
import { MATCH_DEFAULTS, pullServerProfile, pushServerProfile } from '../lib/serverProfile';
import { ApiError } from '../lib/saas/client';
import { DEFAULT_OPEN_TO, terms, type OpenTo, type SearchDefaults } from '../lib/jobQuery';
import { countries, countryName } from '../lib/countries';
import { useResumes } from '../lib/saas/hooks';
import { readResumeText } from '../lib/resumeText';
import { BASE_ACCEPT, baseName, baseReady, storeBase, typeLabel } from '../lib/resumeBases';
import { formatDate } from '../components/account/format';
import { ResumeHint } from '../components/ResumeHint';
import { Link } from 'react-router-dom';
import { yoeRange } from '../lib/yoeRange';
import { yearsFromExperience } from '../lib/onboarding';

/** '' clears a number field; anything else is read as a number. */
const num = (v: string): number | null => (v.trim() === '' || Number.isNaN(Number(v)) ? null : Number(v));
const numValue = (v: number | null | undefined) => (v === null || v === undefined ? '' : String(v));

type Filters = SearchDefaults;
const readFilters = getSearchDefaults;

/** type=month needs yyyy-MM; older profiles hold just a year. */
const monthValue = (v: string) => (/^\d{4}$/.test(v) ? `${v}-01` : v);

/** A collapsed group of sections; opens when the URL hash names one of its sections. */
function Fold({ title, ids, children }: { title: string; ids: string[]; children: React.ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const open = () => { if (ids.includes(location.hash.slice(1)) && ref.current) ref.current.open = true; };
    open();
    window.addEventListener('hashchange', open);
    return () => window.removeEventListener('hashchange', open);
  }, [ids]);
  return (
    <details ref={ref} className="group mt-6 rounded-md border border-border">
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-4 text-sm font-medium text-foreground [&::-webkit-details-marker]:hidden">
        {title}
        <ChevronDown className="size-4 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden="true" />
      </summary>
      <div className="px-4 pb-4">{children}</div>
    </details>
  );
}

export function Profile() {
  const [profile, setProfile] = useState<CandidateProfile>(getStoredProfile);
  const [saving, setSaving] = useState(false);
  const [filters, setFilters] = useState<Filters>(readFilters);
  // The cities box keeps what is typed (spaces, a trailing comma); the profile keeps the list.
  const [citiesText, setCitiesText] = useState(() => (getStoredProfile().preferredCities ?? []).join(', '));
  const [dirty, setDirty] = useState(false);
  const [extensionOk, setExtensionOk] = useState<boolean | null>(null);
  const [newSkill, setNewSkill] = useState('');
  const [newAccomplishment, setNewAccomplishment] = useState('');
  const toast = useToast();
  const { session } = useAuth();
  const signedIn = Boolean(session);
  const [minScore, setMinScore] = useState(MATCH_DEFAULTS.min_score);
  const [clamped, setClamped] = useState('');

  // Signed in: the account's copy wins where it has values (the SYNC_EVENT below reloads the form).
  useEffect(() => {
    if (!signedIn) return;
    pullServerProfile().then((p) => p && setMinScore(p.min_score ?? MATCH_DEFAULTS.min_score));
  }, [signedIn]);

  useEffect(() => {
    const load = () => {
      setProfile(getStoredProfile());
      setCitiesText((getStoredProfile().preferredCities ?? []).join(', '));
      setFilters(readFilters());
    };
    window.addEventListener(SYNC_EVENT, load);
    pingExtension().then(setExtensionOk);
    return () => window.removeEventListener(SYNC_EVENT, load);
  }, []);

  const change = <K extends keyof CandidateProfile>(field: K, value: CandidateProfile[K]) => {
    setProfile((p) => ({ ...p, [field]: value }));
    setDirty(true);
  };
  // The years range: a minimum above the maximum is refused, with the reason under the box.
  const [yoeRangeError, setYoeRangeError] = useState('');
  const changeRange = (field: 'yoeRangeMin' | 'yoeRangeMax', value: number | null) => {
    const other = field === 'yoeRangeMin' ? profile.yoeRangeMax : profile.yoeRangeMin;
    if (value !== null && typeof other === 'number' && (field === 'yoeRangeMin' ? value > other : value < other)) {
      setYoeRangeError("The first number can't be higher than the second.");
      return;
    }
    setYoeRangeError('');
    change(field, value);
  };
  const changeFilter = (field: keyof Filters, value: string) => {
    setFilters((f) => ({ ...f, [field]: value }));
    setDirty(true);
  };

  const save = async () => {
    if (saving) return;
    if (profile.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(profile.email.trim())) return toast('Enter a valid email address.', 'error');
    // A link typed without https:// is completed; anything else that is not a URL blocks the save.
    let nextProfile = profile;
    for (const k of ['linkedinUrl', 'githubUrl', 'portfolioUrl'] as const) {
      const v = nextProfile[k];
      const t = v.trim();
      if (!t) continue;
      const full = /^https?:\/\//i.test(t) ? t : `https://${t}`;
      try { new URL(full); } catch { return toast(`${k.replace('Url', '')} link is not a valid URL.`, 'error'); }
      if (full !== v) nextProfile = { ...nextProfile, [k]: full };
    }
    if (nextProfile !== profile) setProfile(nextProfile);
    setSaving(true);
    try {
      await saveAll(nextProfile);
    } finally {
      setSaving(false);
    }
  };
  const saveAll = async (toSave: CandidateProfile = profile) => {
    saveStoredProfile(toSave);
    setSearchDefaults(filters);
    try {
      await flushAccount();
    } catch {
      return; // the store's toast says why; the form keeps the edits
    }
    setDirty(false);
    pingExtension().then(setExtensionOk);
    try {
      await pushServerProfile({ min_score: minScore });
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) {
        toast(`Saved, but matching did not update: ${e instanceof Error ? e.message : String(e)}`, 'error');
        return;
      }
    }
    toast('Saved to your account', 'success');
  };

  // Lists
  // "Python, SQL" adds two; duplicates (any case) are skipped.
  const addSkill = () => {
    const have = new Set(profile.skills.map((x) => x.toLowerCase()));
    const fresh = newSkill.split(',').map((x) => x.trim()).filter((x) => x && !have.has(x.toLowerCase()) && have.add(x.toLowerCase()));
    if (fresh.length) change('skills', [...profile.skills, ...fresh]);
    setNewSkill('');
  };
  const addAccomplishment = () => {
    const s = newAccomplishment.trim();
    if (!s) return;
    change('keyAccomplishments', [...profile.keyAccomplishments, s]);
    setNewAccomplishment('');
  };
  const addExperience = () =>
    change('experiences', [{ id: `exp_${Date.now()}`, company: '', role: '', startDate: '', endDate: '', current: false, description: '' }, ...profile.experiences]);
  const updateExperience = (id: string, updates: Partial<WorkExperience>) =>
    change('experiences', profile.experiences.map((e) => (e.id === id ? { ...e, ...updates } : e)));
  const addEducation = () => change('education', [{ id: `edu_${Date.now()}`, institution: '', degree: '', fieldOfStudy: '', graduationYear: '' }, ...profile.education]);
  const updateEducation = (id: string, updates: Partial<Education>) => change('education', profile.education.map((e) => (e.id === id ? { ...e, ...updates } : e)));

  // Resumes live in the extension: one PDF for uploads, any number of .tex/.md/.txt as drafting bases.
  const [resumes, setResumes] = useState<ResumeMeta[] | null>(null);
  const [resumeNote, setResumeNote] = useState<string | null>(null);
  const [resumeBusy, setResumeBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    sendExtensionMessage<ResumeMeta[]>({ action: 'list_resumes' }, 4000)
      .then((list) => alive && setResumes(list))
      .catch(() => alive && setResumes(null));
    return () => { alive = false; };
  }, []);
  // The resume is kept in the account (no extension needed); when the extension is connected it also gets a copy for form uploads.
  const accountResumes = useResumes();
  const handleResume = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setResumeBusy(true);
    setResumeNote(null);
    try {
      const text = await readResumeText(file).catch(() => '');
      if (accountResumes.data) {
        await storeBase(file, profile);
        await accountResumes.mutate();
      } else if (!text.trim()) {
        throw new Error('No text could be read from that file. Use a text-based PDF, Word (.docx), .txt or .md.');
      }
      change('resumeFileName', file.name);
      if (text.trim()) change('resumeText', text);
      const kind = resumeKindOf(file);
      if (kind && resumes !== null && file.size <= 5 * 1024 * 1024) {
        const payload = kind === 'pdf' ? { name: file.name, kind, data: await fileToBase64(file) } : { name: file.name, kind, text: await file.text() };
        sendExtensionMessage<ResumeMeta[]>({ action: 'add_resume', payload }, 15_000).then(setResumes, () => {});
      }
      toast('Resume added', 'success');
    } catch (err) {
      setResumeNote(err instanceof Error ? err.message : String(err));
    } finally {
      setResumeBusy(false);
    }
  };
  const removeResume = async (id: string) => {
    try { setResumes(await sendExtensionMessage<ResumeMeta[]>({ action: 'delete_resume', payload: { id } })); } catch (err) { toast(err instanceof Error ? err.message : String(err), 'error'); }
  };
  const markForUploads = async (id: string) => {
    try { setResumes(await sendExtensionMessage<ResumeMeta[]>({ action: 'set_upload_resume', payload: { id } })); } catch (err) { toast(err instanceof Error ? err.message : String(err), 'error'); }
  };
  // "Open to": shown with the defaults until the user changes it; only then is it saved (and For you follows it).
  const openTo = profile.openTo ?? DEFAULT_OPEN_TO;
  const changeOpenTo = (patch: Partial<OpenTo>) => change('openTo', { ...openTo, ...patch });
  const [countryQuery, setCountryQuery] = useState('');
  const countryHits = countryQuery.trim()
    ? countries().filter((c) => !openTo.relocate_countries.includes(c.code) && (c.name.toLowerCase().includes(countryQuery.trim().toLowerCase()) || c.code === countryQuery.trim().toUpperCase())).slice(0, 8)
    : [];
  const addCountry = (code: string) => {
    changeOpenTo({ relocate_countries: [...openTo.relocate_countries, code] });
    setCountryQuery('');
  };
  const kindLabel: Record<ResumeKind, string> = { pdf: 'PDF', tex: 'LaTeX', md: 'Markdown', txt: 'Text' };
  const fullName = `${profile.firstName} ${profile.lastName}`.trim();

  return (
    <Page bottomBar>
      <PageHeader
        title="Profile"
        description="Everything AI writes and scores for you starts here, and the extension fills applications from it. Fill it by hand, or let AI read your resume. It is kept in your account, so every device you sign in on has it; free text is encrypted."
        actions={
          <UpgradeGate feature="ai_resume_import">
            <Button variant="primary" onClick={() => window.dispatchEvent(new CustomEvent('open_onboarding_modal'))}>
              <Sparkles />
              Fill from resume with AI
            </Button>
          </UpgradeGate>
        }
      />

      {(() => {
        const hasResume = (accountResumes.data?.resumes ?? []).length > 0 || Boolean(profile.resumeText || profile.resumeFileName);
        const key = [hasResume, Boolean(filters.roles.trim()), Boolean(profile.firstName.trim() && profile.lastName.trim()), Boolean(profile.email.trim()), profile.skills.length > 0, profile.experiences.length > 0 || profile.totalExperienceYears != null];
        return <p className="-mt-2 mb-4 text-sm text-muted-foreground">{key.filter(Boolean).length} of {key.length} key fields done: resume, target roles, name, email, skills, experience.</p>;
      })()}

      <Section
        id="resume"
        title="Resumes"
        description={
          <>
            Resumes are kept in your account and work on any browser. A .tex resume becomes the template the AI rewrites for each job; PDF, Word, .md and .txt are read into your profile content first. With the extension connected, a PDF can also be attached when a form asks for a resume. Up to 6,000 characters of the resume text are stored with your account profile and used only to compute the matching embedding (also sent to the embedding model provider), deletable by deleting your account.
          </>
        }
      >
        <ResumeHint className="mb-3" to="/documents#resumes" message="Add your resume to get tailored drafts and AI match scores." actionLabel="Add resume" />
        <div className="rounded-md border border-border bg-card">
          {(accountResumes.data?.resumes ?? []).length > 0 ? (
            <ul className="divide-y divide-border">
              {accountResumes.data!.resumes.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
                  <Chip size="sm">{typeLabel(r)}</Chip>
                  <span className="min-w-0 flex-1 truncate text-sm text-foreground">{baseName(r)}</span>
                  <span className="text-xs text-muted-foreground">added {formatDate(r.created_at)}</span>
                  <Chip size="sm" tone={baseReady(r) ? 'good' : undefined}>{baseReady(r) ? 'Parsed' : 'Needs parsing'}</Chip>
                  {r.is_primary && <Chip size="sm">Default</Chip>}
                </li>
              ))}
            </ul>
          ) : (
            <p className="p-4 text-sm text-muted-foreground">No resumes yet. Add a PDF, Word, .txt, .md or .tex file up to 2 MB.</p>
          )}
          {resumeNote && <p role="alert" className="px-4 pb-3 text-sm text-destructive">{resumeNote}</p>}
          {resumes !== null && resumes.length > 0 && (
            <div className="border-t border-border">
              <p className="px-4 pt-3 text-xs text-muted-foreground">Also in the extension, for filling application forms:</p>
              <ul className="divide-y divide-border">
                {resumes.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                    <Chip size="sm">{kindLabel[r.kind]}</Chip>
                    <span className="min-w-0 flex-1 truncate text-sm text-foreground">{r.name}</span>
                    <span className="text-xs text-muted-foreground">{(r.size / 1024).toFixed(0)} KB</span>
                    {r.kind === 'pdf' && (
                      r.forUploads ? (
                        <Chip size="sm" tone="good">Used for uploads</Chip>
                      ) : (
                        <Button size="sm" variant="ghost" onClick={() => markForUploads(r.id)}>Use for uploads</Button>
                      )
                    )}
                    <IconButton label={`Remove ${r.name} from the extension`} size="sm" tone="danger" onClick={() => removeResume(r.id)}>
                      <Trash2 />
                    </IconButton>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border px-4 py-3">
            <label className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-xs border border-border-strong bg-card px-3.5 text-sm font-medium text-foreground hover:bg-muted">
              <Upload className="size-4" />
              {resumeBusy ? 'Adding…' : 'Add resume'}
              <input type="file" accept={BASE_ACCEPT} onChange={handleResume} disabled={resumeBusy} className="sr-only" />
            </label>
            <Link to="/documents#resumes" className="text-sm text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground">Manage resumes in My documents</Link>
          </div>
        </div>
        {resumes === null && (
          <p className="mt-3 text-xs text-muted-foreground">
            Optional: <Link to="/settings" className="underline underline-offset-2">connect the extension</Link> (Chrome or Edge on a computer) to autofill applications.
          </p>
        )}
      </Section>

      <Section
        id="search-defaults"
        title="Search defaults"
        description="Used to filter and rank postings on the Jobs page to match your criteria. Filling from your resume sets these too."
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Target roles" hint="Comma-separated.">
            <Input value={filters.roles} onChange={(e) => changeFilter('roles', e.target.value)} placeholder="Backend Engineer, Platform Engineer" />
          </Field>
          <Field label="Keywords to prioritise" hint="Comma-separated.">
            <Input value={filters.keywords} onChange={(e) => changeFilter('keywords', e.target.value)} placeholder="Go, Postgres" />
          </Field>
          <Field label="Exclude" hint="Postings containing these are hidden.">
            <Input value={filters.excludes} onChange={(e) => changeFilter('excludes', e.target.value)} placeholder="Junior, Intern" />
          </Field>
          <Field label="Location">
            <Input value={filters.location} onChange={(e) => changeFilter('location', e.target.value)} placeholder="Bengaluru, Remote" />
          </Field>
        </div>
        
        <div className="mt-6 rounded-md bg-muted/50 p-4 border border-border">
          <div className="flex items-start gap-3">
            <div className="rounded-full bg-primary/10 p-2 text-primary mt-0.5">
              <Sparkles className="size-4" />
            </div>
            <div>
              <p className="text-sm font-medium text-foreground">How it works</p>
              <p className="mt-1 text-sm text-muted-foreground leading-relaxed">
                Once these defaults are set, head over to the <strong>Jobs</strong> page. Postings are automatically ranked and scored against your profile and search defaults.
              </p>
            </div>
          </div>
        </div>
      </Section>

      <Fold title="Open to and match alerts" ids={['open-to', 'match-alerts']}>
      <Section id="open-to" title="Open to" description={<>Where you would take a job. Searches prioritize these places, your preferred cities first.</>}>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <label className="flex items-start gap-3 rounded-md border border-border bg-card p-3.5 cursor-pointer">
            <input type="checkbox" checked={openTo.india} onChange={(e) => changeOpenTo({ india: e.target.checked })} className="mt-0.5 size-4 accent-primary" />
            <span>
              <span className="block text-base font-medium text-foreground">Jobs in India</span>
              <span className="block text-sm text-muted-foreground">Office, hybrid and remote roles based in India.</span>
            </span>
          </label>
          <Field label="Remote roles based elsewhere" hint="Remote postings you can take from where you live.">
            <Select value={openTo.remote} onChange={(e) => changeOpenTo({ remote: e.target.value as OpenTo['remote'] })}>
              <option value="none">None</option>
              <option value="india">Only those open to India</option>
              <option value="apac">Across Asia-Pacific</option>
              <option value="worldwide">Worldwide</option>
            </Select>
          </Field>
          <div className="sm:col-span-2">
            <Field label="Countries you would relocate to" hint="Search by name or two-letter code.">
              <Input
                type="search"
                value={countryQuery}
                onChange={(e) => setCountryQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && countryHits[0]) {
                    e.preventDefault();
                    addCountry(countryHits[0].code);
                  }
                }}
                placeholder="Germany, Singapore, AE"
                aria-controls="relocate-results"
                autoComplete="off"
              />
            </Field>
            {countryHits.length > 0 && (
              <ul id="relocate-results" aria-label="Matching countries" className="mt-1.5 max-h-60 overflow-y-auto rounded-md border border-border bg-card py-1">
                {countryHits.map((c) => (
                  <li key={c.code}>
                    <button type="button" onClick={() => addCountry(c.code)} className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm text-foreground hover:bg-muted cursor-pointer">
                      {c.name}
                      <span className="font-mono text-xs text-muted-foreground">{c.code}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {countryQuery.trim() && countryHits.length === 0 && <p className="mt-1.5 text-sm text-muted-foreground">No country matches “{countryQuery.trim()}”.</p>}
            {openTo.relocate_countries.length > 0 && (
              <ul aria-label="Relocation countries" className="mt-3 flex flex-wrap gap-2">
                {openTo.relocate_countries.map((code) => (
                  <li key={code}>
                    <Chip size="sm" className="pr-1">
                      {countryName(code)}
                      <button
                        type="button"
                        aria-label={`Remove ${countryName(code)}`}
                        onClick={() => changeOpenTo({ relocate_countries: openTo.relocate_countries.filter((c) => c !== code) })}
                        className="inline-flex size-5 items-center justify-center rounded-full hover:bg-border cursor-pointer"
                      >
                        <X />
                      </button>
                    </Chip>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </Section>

      {signedIn && (
        <Section id="match-alerts" title="Match alerts" description="Your account scores new postings against these defaults in the background. Alerts in Settings › Notifications (push, Telegram) show the ones that score at least this.">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Minimum score for match alerts" hint={clamped || '0 to 100. Postings below it are left out of match alerts.'}>
              <Input
                type="number"
                inputMode="numeric"
                min={0}
                max={100}
                value={minScore}
                onChange={(e) => {
                  const raw = parseInt(e.target.value, 10) || 0;
                  setMinScore(Math.max(0, Math.min(100, raw)));
                  setClamped(raw > 100 || raw < 0 ? `${raw} is outside 0 to 100, so it was set to ${raw > 100 ? 100 : 0}.` : '');
                  setDirty(true);
                }}
              />
            </Field>
          </div>
          {session?.subscription?.plan === 'plus' && (
            <p className="mt-3 flex items-center gap-1.5 text-sm text-muted-foreground">
              <Lock className="size-3.5 shrink-0" aria-hidden="true" />
              <span>Upgrade to Pro for instant alerts. <Link to="/checkout?plan=pro" className="text-foreground underline underline-offset-4">Upgrade to Pro</Link></span>
            </p>
          )}
        </Section>
      )}
      </Fold>

<Fold title="Contact and links" ids={['contact', 'links']}>
      <Section id="contact" title="Contact">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="First name">
            <Input value={profile.firstName} onChange={(e) => change('firstName', e.target.value)} autoComplete="given-name" />
          </Field>
          <Field label="Last name">
            <Input value={profile.lastName} onChange={(e) => change('lastName', e.target.value)} autoComplete="family-name" />
          </Field>
          <Field label="Email">
            <Input type="email" value={profile.email} onChange={(e) => change('email', e.target.value)} autoComplete="email" />
          </Field>
          <Field label="Phone">
            <Input type="tel" value={profile.phone} onChange={(e) => change('phone', e.target.value)} autoComplete="tel" />
          </Field>
          <Field label="Location" hint="City and country, as you would type it on an application." className="sm:col-span-2">
            <Input value={profile.location} onChange={(e) => change('location', e.target.value)} autoComplete="address-level2" />
          </Field>
        </div>
      </Section>

      <Section id="links" title="Links">
        <div className="grid grid-cols-1 gap-4">
          <Field label="LinkedIn">
            <Input type="url" value={profile.linkedinUrl} onChange={(e) => change('linkedinUrl', e.target.value)} placeholder="https://linkedin.com/in/…" />
          </Field>
          <Field label="GitHub">
            <Input type="url" value={profile.githubUrl} onChange={(e) => change('githubUrl', e.target.value)} placeholder="https://github.com/…" />
          </Field>
          <Field label="Portfolio or website">
            <Input type="url" value={profile.portfolioUrl} onChange={(e) => change('portfolioUrl', e.target.value)} placeholder="https://" />
          </Field>
        </div>
      </Section>
      </Fold>

<Fold title="Job search details and work authorization" ids={['job-search', 'authorization']}>
      <Section
        id="job-search"
        title="Job search details"
        description="What application forms in India ask beyond the resume. Every field is optional; uses your cities, work mode and experience to look in the right places."
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Current city">
            <Input value={profile.currentCity ?? ''} onChange={(e) => change('currentCity', e.target.value)} placeholder="Pune" autoComplete="address-level2" />
          </Field>
          <Field label="Preferred cities" hint="Comma-separated. Jobs lists postings here first.">
            <Input
              value={citiesText}
              onChange={(e) => {
                setCitiesText(e.target.value);
                change('preferredCities', terms(e.target.value));
              }}
              placeholder="Bengaluru, Hyderabad"
            />
          </Field>
          <Field label="Work mode">
            <Select value={profile.workMode ?? ''} onChange={(e) => change('workMode', e.target.value as CandidateProfile['workMode'])}>
              <option value="">Not set</option>
              <option value="onsite">Office</option>
              <option value="hybrid">Hybrid</option>
              <option value="remote">Remote only</option>
              <option value="any">Any</option>
            </Select>
          </Field>
          <div className="grid grid-cols-2 gap-4">
            <Field label="Total experience" hint="Years.">
              <Input type="number" inputMode="decimal" min={0} max={50} step={0.5} value={numValue(profile.totalExperienceYears)} onChange={(e) => change('totalExperienceYears', num(e.target.value))} placeholder={String(yearsFromExperience(profile) ?? 4)} />
            </Field>
            <Field label="Relevant experience" hint="Years.">
              <Input type="number" inputMode="decimal" min={0} max={50} step={0.5} value={numValue(profile.relevantExperienceYears)} onChange={(e) => change('relevantExperienceYears', num(e.target.value))} placeholder="3" />
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <Field label="Years I will consider: from" hint={yoeRangeError || 'Jobs asking for years in this range are not marked down. Empty: your total years rounded up, minus 1.'}>
              <Input type="number" inputMode="decimal" min={0} max={50} step={0.5} value={numValue(profile.yoeRangeMin)} onChange={(e) => changeRange('yoeRangeMin', num(e.target.value))} placeholder={String(yoeRange(profile)?.min ?? 3)} />
            </Field>
            <Field label="to" hint="Empty: total years rounded up, plus 1.">
              <Input type="number" inputMode="decimal" min={0} max={50} step={0.5} value={numValue(profile.yoeRangeMax)} onChange={(e) => changeRange('yoeRangeMax', num(e.target.value))} placeholder={String(yoeRange(profile)?.max ?? 5)} />
            </Field>
          </div>
          <label className="flex items-start gap-3 rounded-md border border-border bg-card p-3.5 cursor-pointer">
            <input type="checkbox" checked={Boolean(profile.isFresher)} onChange={(e) => change('isFresher', e.target.checked)} className="mt-0.5 size-4 accent-primary" />
            <span>
              <span className="block text-base font-medium text-foreground">I am a fresher</span>
              <span className="block text-sm text-muted-foreground">No full-time experience yet.</span>
            </span>
          </label>
          <Field label="Graduation year">
            <Input inputMode="numeric" maxLength={4} value={profile.graduationYear ?? ''} onChange={(e) => change('graduationYear', e.target.value.replace(/[^\d]/g, ''))} placeholder="2024" />
          </Field>
          <Field label="Notice period" hint="Days. 0 if you can join immediately.">
            <Input type="number" inputMode="numeric" min={0} max={180} value={numValue(profile.noticePeriodDays)} onChange={(e) => change('noticePeriodDays', num(e.target.value))} placeholder="30" />
          </Field>
          <div className="space-y-2">
            <label className="flex items-center gap-2 text-sm text-foreground cursor-pointer">
              <input type="checkbox" checked={Boolean(profile.servingNotice)} onChange={(e) => change('servingNotice', e.target.checked)} className="size-4 accent-primary" />
              Serving notice now
            </label>
            {profile.servingNotice && (
              <Field label="Last working day">
                <Input type="date" value={profile.lastWorkingDay ?? ''} onChange={(e) => change('lastWorkingDay', e.target.value)} />
              </Field>
            )}
            <label className="flex items-center gap-2 text-sm text-foreground cursor-pointer">
              <input type="checkbox" checked={Boolean(profile.noticeBuyout)} onChange={(e) => change('noticeBuyout', e.target.checked)} className="size-4 accent-primary" />
              Notice buyout possible
            </label>
          </div>
        </div>
        <div className="mt-5 rounded-md border border-border p-4">
          <p className="text-sm font-medium text-foreground">Compensation <span className="font-normal text-muted-foreground">(optional)</span></p>
          <p className="mt-0.5 text-sm text-muted-foreground">
            In lakhs per annum (LPA). Used to fill the CTC questions on application forms and in AI answers; your expected CTC is also compared with a posting's stated pay in match scoring. Leave blank to answer each time.
          </p>
          <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Field label="Current fixed CTC">
              <Input type="number" inputMode="decimal" min={0} step={0.1} value={numValue(profile.currentCtcFixedLpa)} onChange={(e) => change('currentCtcFixedLpa', num(e.target.value))} placeholder="12" />
            </Field>
            <Field label="Current variable">
              <Input type="number" inputMode="decimal" min={0} step={0.1} value={numValue(profile.currentCtcVariableLpa)} onChange={(e) => change('currentCtcVariableLpa', num(e.target.value))} placeholder="2" />
            </Field>
            <Field label="Expected CTC">
              <Input type="number" inputMode="decimal" min={0} step={0.1} value={numValue(profile.expectedCtcLpa)} onChange={(e) => change('expectedCtcLpa', num(e.target.value))} placeholder="18" />
            </Field>
          </div>
        </div>
      </Section>

      <Section id="authorization" title="Work authorization" description="Used to answer eligibility and visa questions on application forms. Leave it unset to answer each time.">
        <div className="grid grid-cols-1 gap-4">
          <Field label="Status">
            <Select value={profile.workAuthorization} onChange={(e) => change('workAuthorization', e.target.value as CandidateProfile['workAuthorization'])}>
              <option value="">Not set</option>
              <option value="INDIAN_CITIZEN">Indian citizen</option>
              <option value="NEED_VISA_ABROAD">Need a visa for roles abroad</option>
              <optgroup label="United States">
                <option value="US_CITIZEN">US citizen</option>
                <option value="PERMANENT_RESIDENT">Permanent resident</option>
                <option value="STUDENT_VISA">Student visa (F-1 / OPT)</option>
                <option value="NEED_SPONSORSHIP">Need sponsorship</option>
              </optgroup>
              <option value="OTHER">Other</option>
            </Select>
          </Field>
          <label className="flex items-start gap-3 rounded-md border border-border bg-card p-3.5 cursor-pointer">
            <input type="checkbox" checked={profile.requiresSponsorship} onChange={(e) => change('requiresSponsorship', e.target.checked)} className="mt-0.5 size-4 accent-primary" />
            <span>
              <span className="block text-base font-medium text-foreground">I will need visa sponsorship</span>
              <span className="block text-sm text-muted-foreground">For roles outside the country you are authorized in, now or in the future.</span>
            </span>
          </label>
        </div>
      </Section>
      </Fold>

<Fold title="Experience, education, summary and skills" ids={['experience', 'education', 'summary']}>
      <Section
        id="experience"
        title="Experience"
        actions={
          <Button size="sm" onClick={addExperience}>
            <Plus />
            Add role
          </Button>
        }
      >
        {profile.experiences.length === 0 ? (
          <p className="text-sm text-muted-foreground">No roles yet. Add the two or three that matter most for the jobs you want.</p>
        ) : (
          <ul className="space-y-4">
            {profile.experiences.map((exp) => (
              <li key={exp.id} className="rounded-md border border-border bg-card p-4">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <Field label="Company">
                    <Input value={exp.company} onChange={(e) => updateExperience(exp.id, { company: e.target.value })} />
                  </Field>
                  <Field label="Title">
                    <Input value={exp.role} onChange={(e) => updateExperience(exp.id, { role: e.target.value })} />
                  </Field>
                  <Field label="Start">
                    <Input type="month" value={monthValue(exp.startDate)} onChange={(e) => updateExperience(exp.id, { startDate: e.target.value })} />
                  </Field>
                  <Field label="End">
                    <Input type="month" value={monthValue(exp.endDate)} disabled={exp.current} onChange={(e) => updateExperience(exp.id, { endDate: e.target.value })} />
                  </Field>
                  <label className="flex items-center gap-2 text-sm text-foreground sm:col-span-2 cursor-pointer">
                    <input type="checkbox" checked={exp.current} onChange={(e) => updateExperience(exp.id, { current: e.target.checked, endDate: e.target.checked ? '' : exp.endDate })} className="size-4 accent-primary" />
                    I currently work here
                  </label>
                  <Field label="What you did" hint="Two or three lines. The extension uses this to answer open questions." className="sm:col-span-2">
                    <Textarea rows={3} value={exp.description} onChange={(e) => updateExperience(exp.id, { description: e.target.value })} />
                  </Field>
                </div>
                <div className="mt-3 flex justify-end">
                  <Button size="sm" variant="danger" onClick={() => change('experiences', profile.experiences.filter((e) => e.id !== exp.id))}>
                    <Trash2 />
                    Remove role
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section
        id="education"
        title="Education"
        actions={
          <Button size="sm" onClick={addEducation}>
            <Plus />
            Add school
          </Button>
        }
      >
        {profile.education.length === 0 ? (
          <p className="text-sm text-muted-foreground">No schools yet.</p>
        ) : (
          <ul className="space-y-4">
            {profile.education.map((edu) => (
              <li key={edu.id} className="rounded-md border border-border bg-card p-4">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <Field label="School" className="sm:col-span-2">
                    <Input value={edu.institution} onChange={(e) => updateEducation(edu.id, { institution: e.target.value })} />
                  </Field>
                  <Field label="Degree">
                    <Input value={edu.degree} onChange={(e) => updateEducation(edu.id, { degree: e.target.value })} placeholder="B.Tech" />
                  </Field>
                  <Field label="Field of study">
                    <Input value={edu.fieldOfStudy} onChange={(e) => updateEducation(edu.id, { fieldOfStudy: e.target.value })} placeholder="Computer Science" />
                  </Field>
                  <Field label="Graduation year">
                    <Input inputMode="numeric" value={edu.graduationYear} onChange={(e) => updateEducation(edu.id, { graduationYear: e.target.value })} placeholder="2019" />
                  </Field>
                </div>
                <div className="mt-3 flex justify-end">
                  <Button size="sm" variant="danger" onClick={() => change('education', profile.education.filter((e) => e.id !== edu.id))}>
                    <Trash2 />
                    Remove school
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section id="summary" title="Summary and skills" description="Short and specific. This is what the extension draws on when a form asks an open question.">
        <div className="grid grid-cols-1 gap-4">
          <Field label="Headline" hint="One line, the way you would introduce yourself.">
            <Input value={profile.headline} onChange={(e) => change('headline', e.target.value)} placeholder="Backend engineer, distributed systems" />
          </Field>
          <Field label="Summary">
            <Textarea rows={4} value={profile.summary} onChange={(e) => change('summary', e.target.value)} />
          </Field>
          <div>
            {/* A form, so a phone keyboard's Enter or Go adds the skill: a keydown check misses keyboards mid-suggestion. */}
            <form onSubmit={(e) => { e.preventDefault(); addSkill(); }}>
              <div className="flex items-start gap-2">
                <Field label="Skills" hint="Press Enter or Add. Separate several with commas." className="min-w-0 flex-1">
                  <Input value={newSkill} onChange={(e) => setNewSkill(e.target.value)} placeholder="Go, Kubernetes" enterKeyHint="done" />
                </Field>
                {/* mt: the label's line (20px) plus Field's 6px gap, so the button sits level with the input */}
                <Button type="submit" className="mt-[26px]" disabled={!newSkill.trim()}>Add</Button>
              </div>
            </form>
            {profile.skills.length > 0 && (
              <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="Skills">
                {profile.skills.map((s) => (
                  <li key={s} className="inline-flex h-7 items-center gap-1 rounded-sm bg-muted pl-2.5 pr-1 text-sm font-medium text-foreground">
                    {s}
                    <IconButton label={`Remove ${s}`} size="sm" className="h-5 w-5" onClick={() => change('skills', profile.skills.filter((x) => x !== s))}>
                      <X className="size-3.5" />
                    </IconButton>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <form onSubmit={(e) => { e.preventDefault(); addAccomplishment(); }}>
              <div className="flex items-start gap-2">
                <Field label="Accomplishments" hint="Concrete outcomes with numbers. Press Enter or Add." className="min-w-0 flex-1">
                  <Input value={newAccomplishment} onChange={(e) => setNewAccomplishment(e.target.value)} placeholder="Cut p99 checkout latency 40%" enterKeyHint="done" />
                </Field>
                <Button type="submit" className="mt-[26px]" disabled={!newAccomplishment.trim()}>Add</Button>
              </div>
            </form>
            {profile.keyAccomplishments.length > 0 && (
              <ul className="mt-2 divide-y divide-border rounded-md border border-border bg-card">
                {profile.keyAccomplishments.map((a, i) => (
                  <li key={`${a}-${i}`} className="flex items-start justify-between gap-2 px-3 py-2 text-sm text-foreground">
                    <span>{a}</span>
                    <IconButton label="Remove accomplishment" size="sm" onClick={() => change('keyAccomplishments', profile.keyAccomplishments.filter((_, j) => j !== i))}>
                      <X />
                    </IconButton>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </Section>
      </Fold>


      

      {/* Save bar */}
      <div className={cn('fixed inset-x-0 bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-20 border-t border-border bg-card/95 backdrop-blur lg:bottom-0')}>
        <div className="mx-auto flex w-full max-w-[760px] items-center justify-between gap-3 px-4 py-2.5 sm:px-6">
          <p className="text-sm text-muted-foreground" aria-live="polite">
            {dirty ? 'Unsaved changes' : !fullName && !profile.email ? 'Nothing saved yet' : extensionOk === null ? fullName : extensionOk ? 'Saved · synced to extension' : 'Saved · extension not connected'}
          </p>
          <Button variant="primary" onClick={save} disabled={!dirty} loading={saving}>
            {saving ? 'Saving…' : 'Save'}
          </Button>
        </div>
      </div>
    </Page>
  );
}
