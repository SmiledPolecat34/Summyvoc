import { CONSENT_VERSION } from '@summyvoc/shared';

/** True when the user accepted the current version of the legal documents. */
export const hasConsented = (prefs: unknown): boolean =>
  (prefs as { consent?: { version?: string } } | undefined)?.consent?.version === CONSENT_VERSION;
