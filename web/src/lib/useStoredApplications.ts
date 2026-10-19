import { useApplicationsStore } from './profileStorage';
import type { TrackedApplication } from '../types/tracker';

/** The account's pipeline; re-renders whenever this tab, another device (on focus) or the extension changes it. */
export function useStoredApplications(): [TrackedApplication[], () => void] {
  return [useApplicationsStore(), () => {}];
}
