import { useMemo, useState } from 'react';
import { Check, Plus } from 'lucide-react';
import { Field, Input, Textarea } from './ui/field';
import { SegmentedControl } from './ui/segmented';
import { cn } from '../lib/utils';
import { useStoredProfile } from '../lib/profileStorage';
import { EMPHASES, LIMITS, MODES, TONES, skillMatch } from '../lib/draftOptions';
import type { DraftEmphasis, DraftMode, DraftTone } from '../lib/saas/client';

export interface DraftUi { tone?: DraftTone; emphasis: DraftEmphasis[]; addSkills: string[]; mode: DraftMode; note: string; extra: string }

const pill = (on: boolean) => cn(
  'inline-flex h-7 items-center gap-1 rounded-full border px-3 text-sm transition-colors',
  on ? 'border-foreground bg-muted text-foreground' : 'border-border text-muted-foreground hover:border-border-strong hover:text-foreground'
);

/**
 * How the draft should read: how much to change (resumes), tone, what to stress, skills the posting asks for that the resume
 * does not show (tick the ones you have, or type another: they are yours to vouch for), a note and free text. What you write
 * here is treated as facts about you, so the draft can use it.
 */
export function DraftControls({ value, onChange, description, isResume }: { value: DraftUi; onChange: (next: DraftUi) => void; description: string; isResume: boolean }) {
  const profile = useStoredProfile();
  const [typed, setTyped] = useState('');
  const { missing } = useMemo(() => skillMatch(profile.skills, description), [profile.skills, description]);
  const set = (p: Partial<DraftUi>) => onChange({ ...value, ...p });
  const has = (s: string) => value.addSkills.some((x) => x.toLowerCase() === s.toLowerCase());
  const toggleSkill = (s: string) => set({ addSkills: has(s) ? value.addSkills.filter((x) => x.toLowerCase() !== s.toLowerCase()) : [...value.addSkills, s].slice(0, LIMITS.addSkills) });
  const toggleEmphasis = (e: DraftEmphasis) =>
    set({ emphasis: value.emphasis.includes(e) ? value.emphasis.filter((x) => x !== e) : value.emphasis.length < LIMITS.emphasis ? [...value.emphasis, e] : [value.emphasis[1], e] });
  const addTyped = () => {
    const s = typed.trim().slice(0, 40);
    if (s && !has(s)) toggleSkill(s);
    setTyped('');
  };
  const shown = [...missing, ...value.addSkills.filter((s) => !missing.some((m) => m.toLowerCase() === s.toLowerCase()))];

  return (
    <div className="space-y-4 rounded-md border border-border p-3">
      {isResume && (
        <div>
          <p className="mb-1.5 text-sm font-medium text-foreground">How much to change</p>
          <SegmentedControl ariaLabel="How much to change" className="flex-wrap overflow-visible" value={value.mode} onChange={(m) => set({ mode: m === 'full' ? 'full' : 'polish' })}
            options={MODES.map((m) => ({ value: m.value as string, label: m.label }))} />
          <p className="mt-1 text-xs text-muted-foreground">{MODES.find((m) => m.value === value.mode)?.hint}</p>
        </div>
      )}
      <div>
        <p className="mb-1.5 text-sm font-medium text-foreground">Tone</p>
        <SegmentedControl ariaLabel="Tone" className="flex-wrap overflow-visible" value={value.tone ?? ''} onChange={(t) => set({ tone: (t || undefined) as DraftTone | undefined })}
          options={TONES.map((t) => ({ value: t.value as string, label: t.label }))} />
      </div>
      <div>
        <p className="mb-1.5 text-sm font-medium text-foreground">Emphasis <span className="font-normal text-muted-foreground">(up to {LIMITS.emphasis})</span></p>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Emphasis">
          {EMPHASES.map((e) => (
            <button key={e.value} type="button" aria-pressed={value.emphasis.includes(e.value)} onClick={() => toggleEmphasis(e.value)} className={pill(value.emphasis.includes(e.value))}>{e.label}</button>
          ))}
        </div>
      </div>
      <div>
        <p className="mb-1 text-sm font-medium text-foreground">Skills you have that the job asks for</p>
        <p className="mb-1.5 text-xs text-muted-foreground">{missing.length ? 'Your resume does not show these. Tick the ones you have and they go into this draft as yours.' : 'Add a skill your resume does not show and it goes into this draft as yours.'}</p>
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Skills to add">
          {shown.map((s) => (
            <button key={s} type="button" aria-pressed={has(s)} onClick={() => toggleSkill(s)} className={cn(pill(has(s)), !has(s) && 'border-dashed')}>
              {has(s) ? <Check className="size-3.5" /> : <Plus className="size-3.5" />}{s}
            </button>
          ))}
          <Input aria-label="Add another skill" className="h-7 w-44" value={typed} maxLength={40} placeholder="Add another skill" onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addTyped(); } }} onBlur={addTyped} />
        </div>
      </div>
      <Field label="Anything else about you" hint={`Facts here are used as yours: a project, a tool you have worked with, a result. ${value.note.length}/${LIMITS.note}`}>
        <Input value={value.note} maxLength={LIMITS.note} onChange={(e) => set({ note: e.target.value })} placeholder="Led a Kubernetes migration at my last job" />
      </Field>
      <details>
        <summary className="cursor-pointer text-sm text-muted-foreground hover:text-foreground">More instructions</summary>
        <div className="mt-2">
          <Field label="In your own words" hint={`What to stress, what to leave out, how to word it. Facts you state are used as yours. ${value.extra.length}/${LIMITS.extra}`}>
            <Textarea rows={3} value={value.extra} maxLength={LIMITS.extra} onChange={(e) => set({ extra: e.target.value })} />
          </Field>
        </div>
      </details>
    </div>
  );
}
