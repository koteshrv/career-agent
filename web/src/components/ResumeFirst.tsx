import { Link } from 'react-router-dom';
import { Upload } from 'lucide-react';
import { Button } from './ui/button';
import { UpgradeGate } from './billing/UpgradeGate';
import { ResumeHint } from './ResumeHint';
import { cn } from '../lib/utils';

/**
 * Stands in for an AI action while the profile has nothing to score or write from (useProfileReadyForAi).
 * "Upload resume" opens the import dialog over the current page, so the user is back on the same posting after it.
 */
export function ResumeFirst({ size = 'md', why = 'We score jobs against it.', className }: { size?: 'sm' | 'md'; why?: string; className?: string }) {
  return (
    <div className={cn('flex flex-wrap items-center gap-x-3 gap-y-1.5', className)}>
      <p className="text-sm text-foreground">Add your resume first. {why}</p>
      <div className="flex items-center gap-3">
        <UpgradeGate feature="ai_resume_import" size={size}>
          <Button variant="primary" size={size} onClick={() => window.dispatchEvent(new CustomEvent('open_onboarding_modal'))}>
            <Upload />
            Upload resume
          </Button>
        </UpgradeGate>
        <Link to="/profile#experience" className="text-sm text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
          or fill in your profile
        </Link>
      </div>
      <ResumeHint className="w-full mt-2" to="/profile#resume" message="Browser extension not connected. Add your resume to score jobs." actionLabel="Add resume" />
    </div>
  );
}
