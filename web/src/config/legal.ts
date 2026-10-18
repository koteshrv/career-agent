/**
 * Every business and legal detail the policy pages print, in one place. Replace each
 * "[Owner to fill: …]" string with the real value. Until then the pages leave out the
 * sentence that would print it (src/pages/Legal.tsx `If`), so no placeholder ever renders.
 */
const fill = (what: string) => `[Owner to fill: ${what}]`;

export const LEGAL = {
  /** When the Privacy, Terms, Refund and Shipping policies take effect, e.g. "1 November 2026". */
  effectiveDate: fill('date these policies take effect'),
  /** The business that runs CareerAgent and is the data fiduciary under India's DPDP Act. */
  entityName: fill('registered legal entity name'),
  entityType: fill('entity type, e.g. sole proprietorship, LLP or private limited company'),
  registeredAddress: fill('registered postal address'),
  registrationNumber: fill('CIN, LLPIN or Udyam registration number'),
  /** Not registered for GST: leave unfilled, and no page prints it. */
  gstin: fill('GSTIN'),
  /** Printed on Terms and the Refund policy. The prices are the whole amount charged. */
  taxWording: 'CareerAgent is not registered for GST, so no GST is charged on these prices. If we register in future, we’ll update the prices and tell you before any change applies to you',

  // One public address for everything; replies to every email the API sends also go here.
  supportEmail: 'support@careeragent.fyi',
  supportPhone: fill('support phone number'),
  supportResponseTime: fill('support response time, e.g. two working days'),
  privacyEmail: 'support@careeragent.fyi',
  securityEmail: 'support@careeragent.fyi',
  securityResponseTime: fill('security report acknowledgement time, e.g. three working days'),

  /** DPDP Act s.8(9)/s.13: someone who answers data-protection questions and grievances. */
  grievanceOfficerName: fill('grievance officer name'),
  grievanceOfficerEmail: 'support@careeragent.fyi',
  grievanceResponseTime: fill('grievance response time, e.g. acknowledge in 48 hours, resolve within 30 days'),

  /** How long an approved refund takes to reach the customer after we issue it. */
  refundTimeline: fill('time for an approved refund to reach the customer, e.g. 5 to 7 working days'),
  /** Tax records survive account deletion for this long. */
  invoiceRetention: fill('statutory retention period for invoices, e.g. 8 years'),

  governingLaw: fill('governing law, e.g. the laws of India'),
  jurisdiction: fill('courts or seat of arbitration, e.g. the courts of Bengaluru'),
} as const;

export type LegalField = keyof typeof LEGAL;
export const isUnfilled = (v: string) => v.startsWith('[Owner to fill:');
