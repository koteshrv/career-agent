import { Link } from 'react-router-dom';
import { TriangleAlert } from 'lucide-react';
import { useStoredProfile } from '../lib/profileStorage';
import { useResumes } from '../lib/saas/hooks';
import { BETA_FREE } from '../lib/beta';
import { isSampleResume } from '../lib/sampleResume';

/** Shown before credits are spent while the resume on file is still a template's sample text. */
export function SampleResumeWarning({ className }: { className?: string }) {
  const profile = useStoredProfile();
  const { data } = useResumes();
  const primary = data?.resumes.find((r) => r.is_primary) ?? data?.resumes[0];
  if (!isSampleResume(profile.resumeText, profile.resumeFileName) && !(primary && isSampleResume(null, primary.filename))) return null;
  return (
    <p role="note" className={`flex items-start gap-2 text-sm text-foreground ${className ?? ''}`}>
      <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span>Your resume is still the template's sample text, so scores and drafts will not reflect you{BETA_FREE ? '' : ' and still use credits'}. <Link to="/profile#resume" className="underline underline-offset-2">Replace it first</Link>.</span>
    </p>
  );
}
