import { Link } from 'react-router-dom';
import { Page, PageHeader } from '../components/ui/page';
import { LEGAL, isUnfilled, type LegalField } from '../config/legal';
import { LINKS } from '../config/links';

/**
 * Privacy, Terms, Refunds, Shipping and Contact. Everything here is written from what the hosted
 * service actually does (career-agent-api: src/saas/* and schema.sql) — if a behaviour changes
 * there, change the matching sentence here. Business details come from src/config/legal.ts.
 */

const a = 'text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground';

/** One business detail from src/config/legal.ts. Unfilled values are highlighted so none ship by accident. */
function F({ k }: { k: LegalField }) {
  const v = LEGAL[k];
  if (!isUnfilled(v)) return <>{v}</>;
  return <mark className="rounded-xs bg-warning-soft px-1.5 py-0.5 text-foreground ring-1 ring-warning/40">{v}</mark>;
}

/** An email address from the config: a mailto link once filled. */
function Email({ k }: { k: 'supportEmail' | 'privacyEmail' | 'securityEmail' | 'grievanceOfficerEmail' }) {
  const v = LEGAL[k];
  return isUnfilled(v) ? <F k={k} /> : <a className={a} href={`mailto:${v}`}>{v}</a>;
}

function Grievance() {
  return (
    <>
      our grievance officer, <F k="grievanceOfficerName" />, at <Email k="grievanceOfficerEmail" />
    </>
  );
}

function Updated() {
  return (
    <p className="mt-8 text-xs text-muted-foreground">
      Effective <F k="effectiveDate" />. We will say so on this page when it changes, and email account holders before
      any change that affects them.
    </p>
  );
}

function Legal({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  return (
    <Page>
      <PageHeader title={title} description={description} />
      <div className="space-y-9 text-sm leading-relaxed text-muted-foreground [&_h2]:text-lg [&_h2]:font-medium [&_h2]:text-foreground [&_h3]:mt-4 [&_h3]:font-medium [&_h3]:text-foreground [&_p]:mt-3 [&_p]:max-w-prose [&_ul]:mt-3 [&_ul]:space-y-2 [&_li]:max-w-prose [&_li]:list-disc [&_li]:ml-5 [&_strong]:font-medium [&_strong]:text-foreground">
        {children}
      </div>
      <Updated />
    </Page>
  );
}

export function Privacy() {
  return (
    <Legal
      title="Privacy"
      description="What the hosted CareerAgent stores, who processes it and where, for how long, and your rights over it."
    >
      <section>
        <h2>The short version</h2>
        <ul>
          <li>You can browse jobs without an account. Your pipeline, drafts and evaluations stay in your browser.</li>
          <li>An account stores your email address, your matching profile, the match scores we compute for you, any node tokens you create, and your billing records.</li>
          <li>AI features run on Google Gemini (paid API tier) in the United States. The AI gets your resume’s text, not the file; a resume PDF is stored, encrypted, only if you keep it in your account.</li>
          <li>We never sell your data, show ads, or apply to jobs for you.</li>
          <li>You can see, correct and delete your data. Deleting your account removes everything except invoices, which tax law makes us keep.</li>
          <li>Self-hosting CareerAgent keeps all of it on your own machine; none of the services below are involved.</li>
        </ul>
      </section>

      <section>
        <h2>Who we are</h2>
        <p>
          The hosted CareerAgent at this domain is run by <F k="entityName" /> (<F k="entityType" />),{' '}
          <F k="registeredAddress" />. We decide why and how your personal data is processed, which makes us the data
          fiduciary under India's Digital Personal Data Protection Act, 2023. For anything in this policy, write to{' '}
          <Email k="privacyEmail" />, or to <Grievance />.
        </p>
      </section>

      <section>
        <h2>Who can use CareerAgent</h2>
        <p>
          CareerAgent is for adults looking for work. You must be 18 or older to create an account. We do not knowingly
          process the personal data of anyone under 18; if you believe a child has an account, write to{' '}
          <Email k="privacyEmail" /> and we will delete it.
        </p>
      </section>

      <section>
        <h2>Without an account</h2>
        <p>
          Job search, filters, your pipeline, follow-ups and your profile work without signing in. That data is held in
          your browser's local storage, and in the companion extension's storage if you install it. We cannot read it,
          and you can export or erase it from <Link to="/settings#data" className={a}>Settings</Link>.
        </p>
        <p>
          Before the job index answers a browser, Cloudflare Turnstile checks that it is not a bot. Passing gives this
          tab a short-lived token, kept in session storage, that the index accepts. Client IP addresses are never stored
          as addresses: when one is needed — to tell reporters of a bad posting apart, or to rate-limit abuse — it is
          first hashed with HMAC-SHA256 under a secret only the server holds.
        </p>
      </section>

      <section>
        <h2>What an account stores, and why</h2>
        <h3>Identity — to sign you in</h3>
        <p>
          Your email address, whether it is verified, and how you signed in (email code, Google or GitHub). Signing in
          with Google or GitHub also stores that provider's user id for you, and the display name and avatar URL it
          returns. We ask those providers for your basic profile and email address, nothing else.
        </p>
        <h3>Sessions — to keep you signed in safely</h3>
        <p>
          One httpOnly cookie, good for 30 days and refreshed while you use the site. The server stores a SHA-256 hash
          of the cookie's value, never the value itself, with the session's expiry, your browser's user-agent string and
          an HMAC hash of the IP address it was created from, so you can tell your sessions apart and we can spot stolen
          ones. Sign-in codes sent by email are stored only as an HMAC, expire in ten minutes, and are deleted once used.
        </p>
        <h3>Matching profile — to find and score jobs for you</h3>
        <p>
          Your headline, skills, target roles, locations, excluded terms, country, minimum match score and whether the
          daily digest is on. The server scores new postings against it and keeps the resulting match scores, which is
          what For you shows when you are signed in. If you fill them in, it also holds your job-search details: current
          and expected CTC, notice period, cities, work mode, experience, graduation year and where you are open to
          working. CTC is never sent to the AI. Voluntary equal-opportunity answers are not part of it and stay in your
          browser.
        </p>
        <h3>Resumes and generated documents — only if you upload or save them</h3>
        <p>
          Resume PDFs you upload (one on Free, up to four on Pro) and the text read from them, and tailored resumes or
          cover letters you choose to save (the latest five on Free, thirty on Pro, each deleted after 90 days). Files
          are encrypted before they are stored. Your resume text is used to score jobs and draft answers for you, and
          is processed by our AI provider as described below. You can download or delete any of them at any time, and
          deleting your account deletes them all.
        </p>
        <h3>Push notifications — only if you turn them on</h3>
        <p>
          If you allow notifications, your browser gives us a push address and keys, which we store to send you match
          alerts. Turning notifications off, or your browser revoking them, deletes that subscription.
        </p>
        <h3>Daily digest — only if you turn it on</h3>
        <p>
          The digest is off unless you opt in, at sign-in or in your profile. When it is on, we email you the best new
          matches once a day. Every digest carries a one-click unsubscribe link, and your profile has the same switch.
        </p>
        <h3>Node tokens — to connect a self-hosted copy</h3>
        <p>
          If you create a token so your self-hosted CareerAgent can reach the hosted index, we store its label, when it
          was made and last used, and a hash of the secret. The secret itself is shown to you once and never stored.
        </p>
        <h3>Billing — to take payment and meet tax law</h3>
        <p>
          If you subscribe: the subscription's status, plan, interval, currency, amount and period dates, and one row
          per invoice (the payment provider's invoice id, amount, currency, status and a link to their receipt). Card
          numbers, UPI handles and bank details never reach our servers: Razorpay takes the payment on its own pages and
          tells us only whether it succeeded.
        </p>
        <h3>Processing logs — to meter credits and fix problems</h3>
        <p>
          Each AI request writes one row recording the feature used, the model, the credits billed, the token counts, an
          estimated cost and whether it succeeded. That row holds no prompt, profile, resume text or generated output.
        </p>
      </section>

      <section>
        <h2>AI features</h2>
        <p>
          Evaluations, drafts and resume import run on Google's Gemini API, on the paid tier, in the United States. Each
          request carries what the feature needs: the job posting, your profile (without the equal-opportunity answers),
          or, for resume import, the text your browser extracted from your resume. The resume file itself is never
          uploaded, and neither its text nor what the AI writes is kept on our servers once the request is answered.
          Under Google's paid-tier terms, Google does not use this content to improve its products.
        </p>
        <p>
          AI output is a suggestion. CareerAgent never sends an application, an email or a message for you.
        </p>
      </section>

      <section>
        <h2>Who else processes your data, and where</h2>
        <ul>
          <li><strong>Google (Gemini API)</strong> — runs the AI features. United States.</li>
          <li><strong>Cloudflare</strong> — hosts this site and the API, runs the Turnstile bot check, tells the pricing page your country, and counts page views with its cookieless Web Analytics (aggregate numbers, no identifiers). Global network.</li>
          <li><strong>Resend</strong> — delivers sign-in codes and, if you opt in, the daily digest. It sees your email address and the message. United States.</li>
          <li><strong>Razorpay</strong> — takes payments and issues receipts, under its own privacy policy. India.</li>
          <li><strong>Google and GitHub</strong> — only if you choose to sign in with them, to confirm who you are.</li>
        </ul>
        <p>
          Each processes your data only to provide its service to us. We never sell your data, and we do not share it
          with anyone else except where the law requires it.
        </p>
        <h3>Transfers outside India</h3>
        <p>
          Using the hosted service means some of your data is processed outside India, mainly in the United States, by
          the processors above. The DPDP Act allows this except to countries the Government of India restricts, and we
          will stop any transfer to a restricted country.
        </p>
      </section>

      <section>
        <h2>The companion extension</h2>
        <p>
          The Chrome extension is optional and separate. On a supported job board it can send the job posting itself to
          the public index and, if you record an outcome, an anonymous application outcome (company, a fingerprint of
          the posting, and whether you were interviewed, rejected or ghosted) that feeds public company response
          statistics. It identifies itself with a random id and a hashed IP, never your name or email. Its source is
          public.
        </p>
      </section>

      <section>
        <h2>How long we keep it</h2>
        <ul>
          <li>Account, matching profile, match scores, node tokens and subscription: for as long as your account exists.</li>
          <li>Processing logs (the AI request log): one year, then deleted.</li>
          <li>Sessions: until they expire or you sign out, 30 days at most.</li>
          <li>Sign-in codes: ten minutes.</li>
          <li>Invoices: kept after deletion, detached from your account, for <F k="invoiceRetention" />, as tax law requires.</li>
        </ul>
      </section>

      <section id="rights">
        <h2>Your rights</h2>
        <ul>
          <li><strong>Access.</strong> Ask for a summary of the personal data we hold about you and who we share it with.</li>
          <li><strong>Correction and completion.</strong> Edit your profile yourself, or ask us to correct anything else.</li>
          <li><strong>Erasure.</strong> Delete your account from <Link to="/account" className={a}>Account</Link>; it is immediate. It cancels any subscription, then removes your user record with its sign-in identities, sessions, profile, match scores, node tokens, AI request log and credit history. Only invoices are kept, detached from you.</li>
          <li><strong>Withdraw consent.</strong> Turn the digest off, delete your account, or ask us to stop any processing that relies on your consent. Withdrawing does not undo what was done before.</li>
          <li><strong>Nomination.</strong> Name someone who can exercise these rights for you if you die or become unable to; tell us who at <Email k="privacyEmail" />.</li>
          <li><strong>Grievances.</strong> Complain to <Grievance />. We respond within <F k="grievanceResponseTime" />.</li>
          <li><strong>The Data Protection Board.</strong> If we do not resolve your grievance, you can complain to the Data Protection Board of India.</li>
        </ul>
        <p>
          Write to <Email k="privacyEmail" /> from the address on your account for any of these. We honour them for
          everyone, wherever you live. Account deletion does not touch your browser: erase that from{' '}
          <Link to="/settings#data" className={a}>Settings</Link>.
        </p>
      </section>

      <section>
        <h2>Cookies</h2>
        <p>
          One cookie, set only after you sign in, which keeps you signed in. No advertising or tracking cookies, so there
          is no consent banner. Everything else the app remembers lives in your browser's local storage.
        </p>
      </section>

      <section>
        <h2>Self-hosting</h2>
        <p>
          The self-hosted CareerAgent (linked as "Self-host on GitHub" at the foot of this page) runs on
          your own computer. Your resume, profile, scores and drafts stay there, and AI requests go from your machine to
          the provider you configure. This policy covers only the hosted service at this domain.
        </p>
      </section>
    </Legal>
  );
}

export function Terms() {
  return (
    <Legal
      title="Terms of service"
      description="The agreement between you and CareerAgent, in plain words."
    >
      <section>
        <h2>Who these are with</h2>
        <p>
          These terms are between you and <F k="entityName" />, <F k="registeredAddress" />, which operates
          CareerAgent. Using the site means you accept them. If you do not, do not use it. You must be 18 or older to
          create an account.
        </p>
      </section>

      <section>
        <h2>What CareerAgent is</h2>
        <p>
          A job search tool. It indexes postings published on company career sites and applicant tracking systems,
          helps you track applications, and — on the Pro plan — scores postings against your profile and drafts
          application material with AI. We are not an employer, a recruiter or an agency. We do not submit applications
          for you, and we have no say in who gets hired.
        </p>
      </section>

      <section>
        <h2>Free and Pro</h2>
        <ul>
          <li><strong>Free.</strong> Search, filters, pipeline, follow-ups, profile and export. No account needed, no payment, no time limit.</li>
          <li><strong>Pro.</strong> Everything in Free plus the AI features, metered in credits: 500 credits each month. Pro also scores new postings against your profile in the background and, if you turn them on, sends alerts for the best matches by email or push. One credit is one posting evaluated, one draft written, or one resume imported.</li>
          <li>Credits reset at the start of each monthly period and do not roll over. 3-month subscriptions get 500 credits each month, not 1,500 at once.</li>
          <li>A failed AI request costs nothing: reserved credits are refunded automatically.</li>
          <li>Pro is for one person. Do not share an account.</li>
        </ul>
      </section>

      <section>
        <h2>Payment, renewal and cancellation</h2>
        <p>
          Pro is billed in advance through Razorpay at the price shown at checkout, and renews automatically each month
          or year until you cancel. Cancelling from <Link to="/account/billing" className={a}>Billing</Link> stops the
          next renewal and leaves Pro working until the end of the period you have paid for. <F k="taxWording" />.
          Invoices carry GSTIN <F k="gstin" />.
        </p>
        <p>
          <strong>Refunds.</strong> A full refund if you ask within 7 days of your first payment. The{' '}
          <Link to="/refund" className={a}>cancellation and refund policy</Link> has the details.
        </p>
        <p>
          If we change the price, we will tell you by email before it applies to you, and you can cancel before the
          change takes effect.
        </p>
      </section>

      <section>
        <h2>What the AI does and does not promise</h2>
        <p>
          AI output is a draft, not advice and not fact. Match scores are an opinion produced by a language model;
          cover letters and emails can be wrong, generic or subtly inaccurate about your own history. Read everything
          before you send it, and never send a claim about yourself that is not true. We are not responsible for what
          you send or for how an employer responds to it.
        </p>
        <p>
          You keep whatever rights you have in the text the AI produces for you. We claim none of it.
        </p>
      </section>

      <section>
        <h2>The job index</h2>
        <p>
          Postings come from employers' own sites and are reproduced so you can find them. They belong to the employers
          who wrote them, they can be out of date or already filled, and we make no promise that any of them is live,
          accurate or genuine. Always apply on the employer's own site, which every posting links to, and tell us when
          one is dead.
        </p>
      </section>

      <section>
        <h2>Using it fairly</h2>
        <ul>
          <li>Do not scrape, bulk-download or resell the index, or use it to build a competing database.</li>
          <li>Do not try to get round the credit limits, the rate limits or the bot check, or share credentials.</li>
          <li>Do not use the AI features to impersonate someone, to produce false claims about qualifications, or for anything illegal.</li>
          <li>Do not attack, overload or probe the service, or interfere with anyone else's use of it.</li>
        </ul>
        <p>
          The web app and the extension are open source under the MIT licence, and that licence governs the code
          itself. These terms govern the hosted service at this domain.
        </p>
      </section>

      <section>
        <h2>Suspension and ending the agreement</h2>
        <p>
          You can stop at any time: cancel Pro, or delete your account from{' '}
          <Link to="/account" className={a}>Account</Link>. We may suspend or close an account that breaks these terms
          or puts the service at risk; if we close a paid account that did nothing wrong, we refund the unused part of
          the period.
        </p>
      </section>

      <section>
        <h2>No warranty, and what we are liable for</h2>
        <p>
          The service is provided as it is. We do not promise it will be available without interruption, that the index
          is complete, or that using it will get you a job. To the extent the law allows, our total liability to you for
          anything connected with CareerAgent is limited to what you paid us in the twelve months before the claim, and
          we are not liable for lost opportunities, lost earnings or indirect losses. Nothing here limits liability that
          cannot lawfully be limited.
        </p>
      </section>

      <section>
        <h2>Changes and governing law</h2>
        <p>
          We may update these terms; the date at the bottom of this page says when they last changed, and we will email
          account holders before a change that materially affects them. These terms are governed by{' '}
          <F k="governingLaw" />, and disputes go to <F k="jurisdiction" />.
        </p>
      </section>
    </Legal>
  );
}

export function Refund() {
  return (
    <Legal
      title="Cancellation and refunds"
      description="How to cancel Pro, when you get your money back, and how long it takes."
    >
      <section>
        <h2>Cancelling</h2>
        <p>
          Cancel any time from <Link to="/account/billing" className={a}>Account › Billing</Link>. There is no fee.
          Cancelling stops the next renewal; Pro keeps working until the end of the period you have paid for, and then
          your account moves to Free. Nothing is deleted when you cancel.
        </p>
      </section>

      <section>
        <h2>Refunds</h2>
        <ul>
          <li><strong>7-day full refund.</strong> If Pro is not working for you, ask within 7 days of your first payment and we refund it in full, monthly (₹299) or 3-month (₹799).</li>
          <li><strong>Renewals</strong> are not refunded. Cancel before the renewal date to avoid the next charge.</li>
          <li><strong>Prepaid passes.</strong> A one-time payment that does not renew follows the same rule: a full refund if you ask within 7 days of paying, none after that. It stays active to the end of the period it covers.</li>
          <li><strong>Charged in error</strong> — twice for the same period, or after you cancelled — is always refunded in full.</li>
          <li>If we close a paid account that did nothing wrong, we refund the unused part of the period.</li>
        </ul>
      </section>

      <section>
        <h2>How to ask</h2>
        <p>
          Email <Email k="supportEmail" /> from the address on your account, with the payment reference from your
          receipt. We reply within <F k="supportResponseTime" />. An approved refund goes back to the original payment
          method through Razorpay and reaches you within <F k="refundTimeline" />, depending on your bank.
        </p>
      </section>

      <section>
        <h2>Prices and tax</h2>
        <p>
          Pro costs ₹299 a month or ₹799 for 3 months. <F k="taxWording" />. Billed by <F k="entityName" />, GSTIN{' '}
          <F k="gstin" />.
        </p>
      </section>
    </Legal>
  );
}

export function Shipping() {
  return (
    <Legal
      title="Shipping and delivery"
      description="CareerAgent is software. Nothing physical is shipped."
    >
      <section>
        <h2>Digital delivery only</h2>
        <p>
          CareerAgent Pro is an online subscription. There are no physical goods and no shipping charges. Pro is
          switched on for your account as soon as the payment is confirmed, usually within a minute, and a receipt is
          emailed to the address on your account.
        </p>
        <p>
          If Pro does not appear on your account within an hour of a successful payment, email{' '}
          <Email k="supportEmail" /> with the payment reference and we will switch it on or refund you.
        </p>
      </section>

      <section>
        <h2>Where it works</h2>
        <p>Anywhere you can open this site. Prices are charged in Indian rupees.</p>
      </section>

      <section>
        <h2>Who delivers it</h2>
        <p>
          <F k="entityName" />, <F k="registeredAddress" />. Questions go to <Email k="supportEmail" />.
        </p>
      </section>
    </Legal>
  );
}

export function Contact() {
  return (
    <Legal
      title="Contact"
      description="How to reach a human, report a problem, or ask about your data."
    >
      <section>
        <h2>Support</h2>
        <p>
          Email <Email k="supportEmail" /> or call <F k="supportPhone" />. We aim to answer within{' '}
          <F k="supportResponseTime" />. Include the email address on your account if your question is about billing or
          AI credits.
        </p>
      </section>

      <section>
        <h2>Bugs and feature requests</h2>
        <p>
          The fastest route is{' '}
          <a className={a} href={LINKS.issues} target="_blank" rel="noreferrer">
            an issue on GitHub
          </a>
          , where development happens in the open. For a posting that is dead, closed or wrong, use the flag on the
          posting itself — three reports hide it from search for everyone.
        </p>
      </section>

      <section>
        <h2>Privacy, data and grievances</h2>
        <p>
          Write to <Email k="privacyEmail" /> for a copy of your data or a correction. You can delete the whole account
          yourself from <Link to="/account" className={a}>Account</Link>; what that removes is set out in the{' '}
          <Link to="/privacy" className={a}>privacy policy</Link>. Complaints go to <Grievance />, and if we do not
          resolve yours you can take it to the Data Protection Board of India.
        </p>
      </section>

      <section>
        <h2>Security</h2>
        <p>
          Report a vulnerability privately to <Email k="securityEmail" /> rather than opening a public issue. We will
          confirm within <F k="securityResponseTime" />.
        </p>
      </section>

      <section>
        <h2>Business details</h2>
        <p>
          <F k="entityName" /> (<F k="entityType" />), <F k="registeredAddress" />. Registration{' '}
          <F k="registrationNumber" />, GSTIN <F k="gstin" />.
        </p>
      </section>
    </Legal>
  );
}
