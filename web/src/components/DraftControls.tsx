import { useMemo } from 'react';
import { Plus } from 'lucide-react';
import { Field, Input, Textarea } from './ui/field';
import { SegmentedControl } from './ui/segmented';
import { cn } from '../lib/utils';
import { saveStoredProfile, useStoredProfile } from '../lib/profileStorage';
import { EMPHASES, LIMITS, TONES, skillMatch } from '../lib/draftOptions';
import type { DraftEmphasis, DraftTone } from '../lib/saas/client';

export interface DraftUi { tone?: DraftTone; emphasis: DraftEmphasis[]; skills: string[] | null; note: string; extra: string }

const pill = (on: boolean) => cn(
  'inline-flex h-7 items-center gap-1 rounded-full border px-3 text-sm transition-colors',
  on ? 'border-foreground bg-muted text-foreground' : 'border-border text-muted-foreground hover:border-border-strong hover:text-foreground'
);

/**
 * How the draft should read: tone, what to stress, which of your skills to feature, a one-line note and (collapsed) free text.
 * Skills start as the profile's skills the posting mentions (the first 6 on); only profile skills can be switched on, and a
 * skill the posting asks for that the profile lacks is offered as "Add to profile" (it is only used once it is there).
 */
export function DraftControls({ value, onChange, description }: { value: DraftUi; onChange: (next: DraftUi) => void; description: string }) {
  const profile = useStoredProfile();
  const { inProfile, others, missing } = useMemo(() => skillMatch(profile.skills, description), [profile.skills, description]);
  const selected = value.skills ?? inProfile.slice(0, LIMITS.skillsOn);
  const set = (p: Partial<DraftUi>) => onChange({ ...value, ...p });
  const toggleSkill = (s: string) => set({ skills: selected.includes(s) ? selected.filter((x) => x !== s) : [...selected, s].slice(0, 8) });
  const toggleEmphasis = (e: DraftEmphasis) =>
    set({ emphasis: value.emphasis.includes(e) ? value.emphasis.filter((x) => x !== e) : value.emphasis.length < LIMITS.emphasis ? [...value.emphasis, e] : [value.emphasis[1], e] });
  const addToProfile = (s: string) => {
    saveStoredProfile({ ...profile, skills: [...profile.skills, s] });
    set({ skills: [...selected, s].slice(0, 8) });
  };
  const shownSkills = [...inProfile, ...others].slice(0, 24);

  return (
    <div className="space-y-4 rounded-md border border-border p-3">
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
      {(shownSkills.length > 0 || missing.length > 0) && (
        <div>
          <p className="mb-1.5 text-sm font-medium text-foreground">Skills to feature</p>
          {shownSkills.length > 0 && (
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Skills to feature">
              {shownSkills.map((s) => (
                <button key={s} type="button" aria-pressed={selected.includes(s)} onClick={() => toggleSkill(s)} className={pill(selected.includes(s))}>{s}</button>
              ))}
            </div>
          )}
          {missing.length > 0 && (
            <div className="mt-2">
              <p className="mb-1 text-xs text-muted-foreground">The posting asks for these and your profile does not list them. Add one only if it is true.</p>
              <div className="flex flex-wrap gap-1.5">
                {missing.map((s) => (
                  <button key={s} type="button" onClick={() => addToProfile(s)} className={cn(pill(false), 'border-dashed')} aria-label={`Add ${s} to profile`}>
                    <Plus className="size-3.5" />{s}<span className="text-xs">Add to profile</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
      <Field label="Note" hint={`One line the draft should respect, such as a project to mention. ${value.note.length}/${LIMITS.note}`}>
        <Input value={value.note} maxLength={LIMITS.note} onChange={(e) => set({ note: e.target.value })} placeholder="Mention my open-source work" />
      </Field>
      <details>
        <summary className="cursor-pointer text-sm text-muted-foreground hover:text-foreground">Advanced</summary>
        <div className="mt-2">
          <Field label="Extra instructions" hint={`Wording and structure only; it cannot add facts. ${value.extra.length}/${LIMITS.extra}`}>
            <Textarea rows={3} value={value.extra} maxLength={LIMITS.extra} onChange={(e) => set({ extra: e.target.value })} />
          </Field>
        </div>
      </details>
    </div>
  );
}
