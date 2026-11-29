import React from 'react';
import { FileText } from 'lucide-react';
import type { ResumeMeta } from '../types';
import { listResumeMetas, getAccountResumeId, chooseAccountResume, chooseExtensionResume } from '../lib/storage';
import { accountResumes, type AccountResume } from '../lib/backend';

/** Which PDF autofill attaches: one saved in the extension (tailored drafts from the dashboard) or one in the account. */
export const ResumePicker: React.FC = () => {
  const [local, setLocal] = React.useState<ResumeMeta[]>([]);
  const [account, setAccount] = React.useState<AccountResume[]>([]);
  const [accountId, setAccountId] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    const [l, a, id] = await Promise.all([listResumeMetas(), accountResumes(), getAccountResumeId()]);
    setLocal(l.filter((r) => r.kind === 'pdf'));
    setAccount(a);
    setAccountId(id);
  }, []);

  React.useEffect(() => {
    load();
    // The dashboard's "Use in extension" adds a PDF while the panel is open.
    const onChange = (changes: Record<string, unknown>, area: string) => {
      if (area === 'local' && ('careeragent_resumes' in changes || 'careeragent_account_resume' in changes)) load();
    };
    chrome.storage.onChanged.addListener(onChange);
    return () => chrome.storage.onChanged.removeListener(onChange);
  }, [load]);

  if (!local.length && !account.length) return null;
  const chosenLocal = local.find((r) => r.forUploads);
  const chosenAccount = account.find((r) => r.id === accountId) ?? account.find((r) => r.is_primary) ?? account[0];
  const value = chosenLocal ? `ext:${chosenLocal.id}` : chosenAccount ? `acct:${chosenAccount.id}` : '';

  const pick = async (v: string) => {
    const [src, id] = [v.slice(0, v.indexOf(':')), v.slice(v.indexOf(':') + 1)];
    if (src === 'ext') await chooseExtensionResume(id);
    else await chooseAccountResume(id);
    load();
  };

  return (
    <label className="flex h-9 items-center gap-2 rounded-lg border border-border bg-card px-3.5 text-[13px]">
      <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="shrink-0 text-muted-foreground">Resume</span>
      <select value={value} onChange={(e) => pick(e.target.value)} aria-label="Resume autofill attaches" className="min-w-0 flex-1 cursor-pointer truncate bg-transparent text-right font-medium text-foreground outline-none">
        {local.length > 0 && (
          <optgroup label="Tailored drafts (in the extension)">
            {local.map((r) => <option key={r.id} value={`ext:${r.id}`}>{r.name}</option>)}
          </optgroup>
        )}
        {account.length > 0 && (
          <optgroup label="Your CareerAgent account">
            {account.map((r) => <option key={r.id} value={`acct:${r.id}`}>{r.filename}{r.is_primary ? ' (primary)' : ''}</option>)}
          </optgroup>
        )}
      </select>
    </label>
  );
};
