/**
 * Selfhosted resume files (/api/resumes) and the RAG knowledge base
 * (/api/knowledge), ported from career-agent's SettingsPage and
 * KnowledgeBasePage. Rendered on /profile in selfhosted builds only.
 */
import { useEffect, useRef, useState } from 'react';
import { Database, FileText, Plus, Trash2, Upload } from 'lucide-react';
import { del, get, post, postForm } from '../../lib/selfhosted/client';
import { Button } from '../ui/button';
import { IconButton } from '../ui/icon-button';
import { Field, Input, Textarea } from '../ui/field';
import { Section } from '../ui/page';
import { useToast } from '../ui/toast';

const say = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function ServerResumes() {
  const toast = useToast();
  const [names, setNames] = useState<string[]>([]);
  const [customName, setCustomName] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const load = () => get<{ resumes: string[] }>('/api/resumes').then((r) => setNames(r.resumes || [])).catch(() => undefined);
  useEffect(() => { void load(); }, []);

  const upload = async () => {
    if (!file) return;
    setBusy(true);
    try {
      const form = new FormData();
      form.append('file', file);
      if (customName.trim()) form.append('name', customName.trim());
      const res = await postForm<{ resumes: string[] }>('/api/resumes/upload', form);
      setNames(res.resumes || []);
      setFile(null);
      setCustomName('');
      if (fileInput.current) fileInput.current.value = '';
      toast('Resume uploaded. Tailored resumes and cover letters can use it now.', 'success');
    } catch (e) {
      toast(say(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (name: string) => {
    try {
      const res = await del<{ resumes: string[] }>(`/api/resumes/${encodeURIComponent(name)}`);
      setNames(res.resumes || []);
      toast(`Deleted ${name}`, 'success');
    } catch (e) {
      toast(say(e), 'error');
    }
  };

  return (
    <Section
      id="resumes"
      title="Resumes"
      description="PDF or LaTeX files kept on this machine. A .tex resume becomes the template the AI rewrites per job; uploading one also re-extracts your keywords and target roles."
    >
      <div className="rounded-md border border-border bg-card">
        {names.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">No resumes yet.</p>
        ) : (
          <ul className="divide-y divide-border">
            {names.map((name) => (
              <li key={name} className="flex items-center gap-3 px-4 py-3">
                <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate text-sm text-foreground">{name}</span>
                <IconButton label={`Delete ${name}`} size="sm" tone="danger" onClick={() => remove(name)}>
                  <Trash2 />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
        <div className="space-y-3 border-t border-border p-4">
          <div className="flex flex-wrap items-end gap-3">
            <label className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-xs border border-border-strong bg-card px-3.5 text-sm font-medium text-foreground hover:bg-muted">
              <Upload className="size-4" aria-hidden="true" />
              {file ? file.name : 'Choose .pdf or .tex'}
              <input
                ref={fileInput}
                type="file"
                accept=".pdf,.tex"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                className="sr-only"
              />
            </label>
            <Field label="Name" hint="Blank keeps the original filename." className="min-w-56 flex-1">
              <Input value={customName} onChange={(e) => setCustomName(e.target.value)} placeholder="backend-resume" />
            </Field>
            <Button variant="primary" onClick={upload} disabled={!file || busy}>
              {busy ? 'Uploading' : 'Upload'}
            </Button>
          </div>
        </div>
      </div>
    </Section>
  );
}

interface KnowledgeItem {
  id: string;
  text: string;
}

export function KnowledgeBase() {
  const toast = useToast();
  const [items, setItems] = useState<KnowledgeItem[] | null>(null);
  const [text, setText] = useState('');
  const [adding, setAdding] = useState(false);

  const load = () => get<KnowledgeItem[]>('/api/knowledge').then(setItems).catch((e) => { toast(say(e), 'error'); setItems([]); });
  useEffect(() => { void load(); }, []);

  const add = async () => {
    if (!text.trim()) return;
    setAdding(true);
    try {
      const res = await post<{ count: number }>('/api/knowledge', { text });
      setText('');
      await load();
      toast(res.count ? `Embedded ${res.count} ${res.count === 1 ? 'chunk' : 'chunks'}` : 'Nothing to embed: write at least a sentence.', res.count ? 'success' : 'error');
    } catch (e) {
      toast(say(e), 'error');
    } finally {
      setAdding(false);
    }
  };

  const remove = async (id: string) => {
    try {
      await del(`/api/knowledge/${id}`);
      setItems((prev) => prev?.filter((i) => i.id !== id) ?? null);
    } catch (e) {
      toast(say(e), 'error');
    }
  };

  return (
    <Section
      id="knowledge"
      title="Knowledge base"
      description="Paste paragraphs from your master resume, LinkedIn or project write-ups. Blank lines split them into chunks; the AI retrieves the relevant ones when it writes for a job."
    >
      <div className="space-y-4">
        <Field label="Add experience" hideLabel>
          <Textarea
            rows={5}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Led the migration of a legacy monolith to microservices on Kubernetes, cutting deploy time 40%..."
          />
        </Field>
        <div className="flex justify-end">
          <Button variant="primary" onClick={add} disabled={adding || !text.trim()}>
            <Plus />
            {adding ? 'Embedding' : 'Add to knowledge base'}
          </Button>
        </div>

        {items === null ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : items.length === 0 ? (
          <p className="flex items-center gap-2 rounded-md border border-border bg-card p-4 text-sm text-muted-foreground">
            <Database className="size-4" aria-hidden="true" />
            Empty. Anything you add above grounds every generated resume and letter.
          </p>
        ) : (
          <ul className="divide-y divide-border rounded-md border border-border bg-card">
            {items.map((item) => (
              <li key={item.id} className="flex items-start gap-3 px-4 py-3">
                <p className="min-w-0 flex-1 whitespace-pre-wrap text-sm leading-relaxed text-foreground">{item.text}</p>
                <IconButton label="Delete entry" size="sm" tone="danger" onClick={() => remove(item.id)}>
                  <Trash2 />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Section>
  );
}
