export type ApplicationStatus = 'SAVED' | 'APPLIED' | 'INTERVIEWING' | 'OFFER' | 'ARCHIVED';

export interface TrackedApplication {
  id: string;
  company: string;
  title: string;
  location?: string;
  url: string;
  salary?: string;
  status: ApplicationStatus;
  appliedDate: string; // ISO date
  followUpDate?: string; // ISO date (typically appliedDate + 3 days)
  followedUp?: boolean;
  notes?: string;
  contactName?: string;
  contactEmail?: string;
  atsProvider?: string;
  updatedAt: string;
}

export const STATUS_ORDER: ApplicationStatus[] = ['SAVED', 'APPLIED', 'INTERVIEWING', 'OFFER', 'ARCHIVED'];

/**
 * The single source of status presentation: soft ground, saturated dot, state-coloured text (each pair >= 4.5:1).
 * Saved is neutral, Applied is info, Interviewing is processing (brand), Offer is success.
 */
export const STATUS_CONFIG: Record<ApplicationStatus, { label: string; dot: string; text: string; bar: string; pill: string }> = {
  SAVED: { label: 'Saved', dot: 'bg-muted-foreground', text: 'text-foreground', bar: 'bg-muted-foreground', pill: 'bg-muted' },
  APPLIED: { label: 'Applied', dot: 'bg-dot-blue', text: 'text-info', bar: 'bg-dot-blue', pill: 'bg-info-soft' },
  INTERVIEWING: { label: 'Interviewing', dot: 'bg-primary', text: 'text-primary-text', bar: 'bg-primary', pill: 'bg-primary-soft' },
  OFFER: { label: 'Offer', dot: 'bg-dot-green', text: 'text-success', bar: 'bg-dot-green', pill: 'bg-success-soft' },
  ARCHIVED: { label: 'Archived', dot: 'bg-line-strong', text: 'text-muted-foreground', bar: 'bg-line-strong', pill: 'bg-muted' },
};
