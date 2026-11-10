import { Link } from 'react-router-dom';
import { FileText, ArrowRight } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useExtensionStatus } from '../lib/useExtensionStatus';
import { useStoredProfile, useProfileReadyForAi } from '../lib/profileStorage';
import { useResumes } from '../lib/saas/hooks';
import { shouldShowResumeHint, checkHasResume } from '../lib/resumeHint';
import { cn } from '../lib/utils';

export interface ResumeHintProps {
  /** Target route link when clicked. Defaults to '/profile#resume'. */
  to?: string;
  /** Gentle hint description. Defaults to 'Add your resume to get tailored drafts and match scores.' */
  message?: string;
  /** Action button or link label. Defaults to 'Add resume'. */
  actionLabel?: string;
  /** Optional click handler (e.g. to open resume upload dialog directly). */
  onClick?: () => void;
  className?: string;
}

/**
 * A gentle Graphite-styled hint showing when the extension is not connected and no resume exists yet.
 * Hides automatically when signed out, when the extension connects, or when a resume exists.
 */
export function ResumeHint({
  to = '/profile#resume',
  message = 'Add your resume to get tailored drafts and match scores.',
  actionLabel = 'Add resume',
  onClick,
  className,
}: ResumeHintProps) {
  const { session } = useAuth();
  const isSignedIn = Boolean(session);
  const extension = useExtensionStatus();
  const profile = useStoredProfile();
  const profileReady = useProfileReadyForAi();
  const { data: resumesData } = useResumes();

  const hasResume = checkHasResume({
    resumeFileName: profile.resumeFileName,
    resumeText: profile.resumeText,
    hasStoredResumes: Boolean(resumesData?.resumes && resumesData.resumes.length > 0),
    profileReady,
  });

  const show = shouldShowResumeHint({
    isExtensionConnected: extension === true,
    hasResume,
    isSignedIn,
  });

  if (!show) return null;

  return (
    <div
      role="note"
      className={cn(
        'flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-muted/40 px-3.5 py-2.5 text-xs text-muted-foreground',
        className
      )}
    >
      <div className="flex items-center gap-2">
        <FileText className="size-3.5 shrink-0 text-foreground" aria-hidden="true" />
        <span className="font-normal text-foreground">{message}</span>
      </div>
      {onClick ? (
        <button
          type="button"
          onClick={() => {
            if (!isSignedIn) return;
            onClick();
          }}
          className="inline-flex items-center gap-1 font-medium text-primary-text underline-offset-4 hover:underline cursor-pointer"
        >
          <span>{actionLabel}</span>
          <ArrowRight className="size-3" aria-hidden="true" />
        </button>
      ) : (
        <Link
          to={to}
          className="inline-flex items-center gap-1 font-medium text-primary-text underline-offset-4 hover:underline"
        >
          <span>{actionLabel}</span>
          <ArrowRight className="size-3" aria-hidden="true" />
        </Link>
      )}
    </div>
  );
}
