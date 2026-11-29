import { useEffect, useState } from 'react';
import { Button } from '../components/ui/button';
import { Field, Input, Select } from '../components/ui/field';
import { useToast } from '../components/ui/toast';
import { adminFeatures, adminSetFeatures, type AdminFeatures as Features } from './api';
import { Err, errText } from './AdminKit';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
type Switch = 'digest_enabled' | 'nl_search_enabled' | 'similar_jobs_enabled' | 'first_tailor_bonus_enabled';

/** Owner switches for the AI extras: weekly digest, natural-language search, similar jobs and the first-tailor bonus. Saved changes are audited by the API. */
export function AdminFeatures() {
  const toast = useToast();
  const [f, setF] = useState<Features | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { adminFeatures().then(setF, (e) => setError(errText(e))); }, []);
  if (!f) return error ? <Err>{error}</Err> : <p role="status" className="text-sm text-muted-foreground">Loading…</p>;

  const set = (p: Partial<Features>) => setF({ ...f, ...p });
  const toggle = (key: Switch, label: string, hint: string) => (
    <label className="flex items-start gap-2 text-sm">
      <input type="checkbox" className="mt-1" checked={f[key]} onChange={(e) => set({ [key]: e.target.checked })} />
      <span><span className="text-foreground">{label}</span><span className="block text-xs text-muted-foreground">{hint}</span></span>
    </label>
  );
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const { defaults, ...body } = f as Features & { defaults?: Features };
      void defaults;
      setF(await adminSetFeatures(body));
      toast('Feature settings saved', 'success');
    } catch (err) { setError(errText(err)); } finally { setBusy(false); }
  };

  return (
    <form onSubmit={save} className="max-w-md space-y-4">
      <Err>{error}</Err>
      {toggle('digest_enabled', 'Weekly digest email', 'Off stops every digest run.')}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Digest day" hint="Per user means each person's own day.">
          <Select value={f.digest_weekday === null ? '' : String(f.digest_weekday)} onChange={(e) => set({ digest_weekday: e.target.value === '' ? null : Number(e.target.value) })}>
            <option value="">Per user</option>
            {DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
          </Select>
        </Field>
        <Field label="Jobs per digest" hint="1 to 50."><Input type="number" min={1} max={50} value={f.digest_max_items} onChange={(e) => set({ digest_max_items: Number(e.target.value) })} /></Field>
      </div>
      {toggle('nl_search_enabled', 'Search as filters', 'The free sentence-to-filters button in the job search.')}
      {toggle('similar_jobs_enabled', 'Similar jobs', 'The block under a job description.')}
      {toggle('first_tailor_bonus_enabled', 'First tailor bonus', 'Credits added once per user after their first successful tailor.')}
      <Field label="Bonus credits" hint="Multiples of 0.25, up to 20."><Input type="number" step={0.25} min={0.25} max={20} value={f.first_tailor_bonus_credits} onChange={(e) => set({ first_tailor_bonus_credits: Number(e.target.value) })} /></Field>
      <Button type="submit" variant="primary" loading={busy}>Save</Button>
    </form>
  );
}
