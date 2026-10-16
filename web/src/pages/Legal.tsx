import { Link } from 'react-router-dom';
import { Page, PageHeader } from '../components/ui/page';

/**
 * Privacy, Terms and Contact. Everything here is written from what the code actually does
 * (career-agent-api: src/saas/{auth,session,billing,credits,ai}.ts and schema.sql) — if a
 * behaviour changes there, change the matching sentence here.
 *
 * <Todo> marks the business and legal details only the owner can supply. Fill every one of
 * them in before taking money or submitting the privacy URL for Google OAuth verification.
 */

const a = 'text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground';

/** A detail only the owner can fill in. Deliberately loud so none of them ship by accident. */
function Todo({ children }: { children: React.ReactNode }) {
  return (
    <mark className="rounded-xs bg-warning-soft px-1.5 py-0.5 text-foreground ring-1 ring-warning/40">
      TO FILL: {children}
    </mark>
  );
}

function Updated() {
  // ponytail: the date the owner publishes these, kept by hand. A build-time constant is overkill
  // for a page that changes a handful of times a year.
  return (
    <p className="mt-8 text-xs text-muted-foreground">
      Last updated <Todo>date these take effect</Todo>. We will say so on this page when they change,
      and email account holders before any change that affects them.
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
      description="What CareerAgent stores, what it never stores, and how to delete all of it."
    >
      <section>
        <h2>The short version</h2>
        <ul>
          <li>Browsing jobs needs no account. Your profile, pipeline, drafts and match scores live in your browser, not on our servers.</li>
          <li>With an account we store your email address, how you signed in, your subscription and invoices, and a content-free log of each AI request.</li>
          <li>Your resume is never uploaded. Its text is read in your browser, sent with the one AI request that needs it, and not kept afterwards.</li>
          <li>No advertising, no analytics scripts, no third-party trackers, and we never sell or share your data for marketing.</li>
          <li>Deleting your account removes it all except the invoices tax law requires us to keep.</li>
        </ul>
      </section>

      <section>
        <h2>Who we are</h2>
        <p>
          CareerAgent is operated by <Todo>registered legal entity name</Todo>, <Todo>registered address</Todo>.
          For anything in this policy, write to <Todo>privacy contact email</Todo>. Indian users may also contact
          our grievance officer, <Todo>grievance officer name and email (India DPDP Act)</Todo>.
        </p>
      </section>

      <section>
        <h2>Using CareerAgent without an account</h2>
        <p>
          Job search, filters, your pipeline, follow-ups and your profile work without signing in. That data is held in
          your browser's local storage, and in the companion extension's storage if you install it. We cannot read it,
          and you can export or erase it from <Link to="/settings#data" className={a}>Settings</Link>.
        </p>
        <p>
          Our job index answers search requests without identifying you. Client IP addresses are never stored as
          addresses: when one is needed — to tell reporters of a bad posting apart, or to rate-limit abuse — it is first
          hashed with HMAC-SHA256 under a secret only the server holds. Before the job index answers a browser we run a
          Cloudflare Turnstile check, which is a bot check, not a tracker.
        </p>
      </section>

      <section>
        <h2>What an account stores</h2>
        <h3>Identity</h3>
        <p>
          Your email address, whether it is verified, and how you signed in (email code, Google or GitHub). Signing in
          with Google or GitHub also stores that provider's user id for you, and the display name and avatar URL the
          provider returns. We ask those providers for your basic profile and email address, nothing else, and we never
          post anything or read anything else in your account there.
        </p>
        <h3>Sessions</h3>
        <p>
          One httpOnly cookie, good for 30 days and refreshed while you use the site. The server stores a SHA-256 hash
          of the cookie's value — never the value itself — with the session's expiry, your browser's user-agent string
          and an HMAC hash of the IP address it was created from, so you can tell your own sessions apart and we can
          spot stolen ones. Sign-in codes sent by email are stored only as an HMAC, expire in ten minutes, and are
          deleted the moment they are used.
        </p>
        <h3>Billing</h3>
        <p>
          If you subscribe: the subscription's status, plan, interval, currency, amount and period dates, and one row
          per invoice (the payment provider's invoice id, amount, currency, status and a link to their receipt). Card
          numbers, UPI handles and bank details never reach our servers — the payment is taken by Razorpay on their own
          pages, and they tell us only whether it succeeded.
        </p>
        <h3>AI usage</h3>
        <p>
          Each AI request writes one row recording the feature used, the model, the credits billed, the number of input
          and output tokens, an estimated cost and whether it succeeded. That row holds no prompt, no profile, no resume
          text and no generated output. Separate counters track credits used in the current period so the 500 included
          credits can be enforced.
        </p>
      </section>

      <section>
        <h2>What we do not store</h2>
        <ul>
          <li><strong>Your resume.</strong> The text is extracted in your browser and sent only with the import request. The file itself is never uploaded, and neither the text nor the extracted fields are kept on the server once the request is answered.</li>
          <li><strong>Your profile.</strong> It is sent with each evaluation or draft request so the model can use it, then discarded. We strip the voluntary EEO answers (gender, veteran and disability status) before sending; they never leave your browser.</li>
          <li><strong>What the AI wrote.</strong> Scores, cover letters and emails are returned to your browser and saved there, not on our servers.</li>
          <li><strong>Your IP address,</strong> in readable form, anywhere.</li>
        </ul>
      </section>

      <section>
        <h2>Who else processes your data</h2>
        <ul>
          <li><strong>Google and GitHub</strong> — only if you choose to sign in with them, to confirm who you are.</li>
          <li><strong>Razorpay</strong> — subscription payments and invoices, under their own privacy policy.</li>
          <li><strong>Resend</strong> — delivers sign-in code emails; it sees your email address and the code.</li>
          {/* ponytail: whether that content can be used to improve Google's models depends on the API tier
              the owner pays for. Add the sentence here once that is settled, don't guess at it. */}
          <li><strong>Google (Gemini API)</strong> — runs the AI features. Your profile, the job posting, or your resume text go to it with the request that needs them, under Google's API terms, and it returns the score or the draft.</li>
          <li><strong>Cloudflare</strong> — serves this site and runs the bot check in front of the job index.</li>
        </ul>
        <p>
          We never sell your data, and we do not share it with anyone else except where the law requires it.
        </p>
      </section>

      <section>
        <h2>The companion extension</h2>
        <p>
          The Chrome extension is optional and separate. When you use it on a supported job board it sends the job
          posting itself to the public index, and, if you record an outcome, an anonymous application outcome (company,
          a fingerprint of the posting, and whether you were interviewed, rejected or ghosted) that feeds the public
          company response statistics. It identifies itself with a random id and a hashed IP, never your name or email.
          <Link to="/about#privacy" className={a}> The About page</Link> describes this in more detail, and its source is public.
        </p>
      </section>

      <section>
        <h2>How long we keep it</h2>
        <ul>
          <li>Account, subscription and AI usage rows: for as long as your account exists.</li>
          <li>Sessions: until they expire or you sign out, 30 days at most.</li>
          <li>Sign-in codes: ten minutes.</li>
          <li>Invoices: kept after deletion, detached from your account, for <Todo>statutory retention period for tax records, e.g. 8 years</Todo>.</li>
        </ul>
      </section>

      <section>
        <h2>Deleting your account</h2>
        <p>
          <Link to="/account" className={a}>Account</Link> has a delete button, and it is immediate. It cancels any
          active subscription with the payment provider first, then deletes your user record, which takes your sign-in
          identities, sessions, AI request log and credit history with it, and clears any pending sign-in code. Your
          invoices are kept but detached from your account, because tax law requires the record of a payment to survive
          it. Nothing in your browser is touched by this: erase that from{' '}
          <Link to="/settings#data" className={a}>Settings</Link>.
        </p>
        <p>
          You can also ask us for a copy of what we hold, or for a correction, at <Todo>privacy contact email</Todo>.
          Depending on where you live you may have further rights over your data; we honour them for everyone.
        </p>
      </section>

      <section>
        <h2>Cookies</h2>
        <p>
          One cookie, set only after you sign in, which keeps you signed in. No advertising or analytics cookies, so
          there is no consent banner to click away. Everything else the app remembers lives in your browser's local
          storage and never leaves it.
        </p>
      </section>

      <section>
        <h2>Children</h2>
        <p>
          CareerAgent is not meant for anyone under <Todo>minimum age, e.g. 18, or 16 under GDPR</Todo>, and we do not
          knowingly create accounts for them.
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
          These terms are between you and <Todo>registered legal entity name</Todo>, <Todo>registered address</Todo>,
          which operates CareerAgent. Using the site means you accept them. If you do not, do not use it.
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
          <li><strong>Free.</strong> Search, filters, saved searches, pipeline, follow-ups, profile and export. No account needed, no payment, no time limit.</li>
          <li><strong>Pro.</strong> Everything in Free plus the AI features, metered in credits: 500 credits each month. One credit is one posting evaluated, one draft written, or one resume imported.</li>
          <li>Credits reset at the start of each monthly period and do not roll over. Yearly subscriptions get 500 credits each month, not 6,000 at once.</li>
          <li>A failed AI request costs nothing: reserved credits are refunded automatically.</li>
          <li>Pro is for one person. Do not share an account.</li>
        </ul>
      </section>

      <section>
        <h2>Payment, renewal and cancellation</h2>
        <p>
          Pro is billed in advance through Razorpay at the price shown at checkout, and renews automatically each month
          or year until you cancel. Cancelling from <Link to="/account/billing" className={a}>Billing</Link> stops the
          next renewal and leaves Pro working until the end of the period you have paid for. Prices include{' '}
          <Todo>tax wording, e.g. "GST at 18%, included in the price", and the GSTIN to print on invoices</Todo>.
        </p>
        <p>
          <strong>Refunds.</strong> <Todo>refund policy: what is refundable, within how long, and how to ask. Indian
          payment rules require this to be stated plainly before checkout.</Todo>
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
          <Todo>governing law</Todo>, and disputes go to the courts of <Todo>jurisdiction / seat of arbitration</Todo>.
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
          Email <Todo>support email address</Todo>. We aim to answer within{' '}
          <Todo>response time you are willing to commit to, e.g. two working days</Todo>. Include the email address on
          your account if your question is about billing or AI credits.
        </p>
      </section>

      <section>
        <h2>Bugs and feature requests</h2>
        <p>
          The fastest route is{' '}
          <a className={a} href="https://github.com/koteshrv/career-agent-web/issues" target="_blank" rel="noreferrer">
            an issue on GitHub
          </a>
          , where development happens in the open. For a posting that is dead, closed or wrong, use the flag on the
          posting itself — three reports hide it from search for everyone.
        </p>
      </section>

      <section>
        <h2>Privacy, data and deletion</h2>
        <p>
          Write to <Todo>privacy contact email</Todo> for a copy of your data or a correction. You can delete the whole
          account yourself from <Link to="/account" className={a}>Account</Link>; what that removes is set out in the{' '}
          <Link to="/privacy" className={a}>privacy policy</Link>. Indian users may also contact our grievance officer,{' '}
          <Todo>grievance officer name and email</Todo>.
        </p>
      </section>

      <section>
        <h2>Security</h2>
        <p>
          Report a vulnerability privately to <Todo>security contact email</Todo> rather than opening a public issue.
          We will confirm within <Todo>disclosure response time, e.g. three working days</Todo>.
        </p>
      </section>

      <section>
        <h2>Business details</h2>
        <p>
          <Todo>registered legal entity name</Todo>, <Todo>registered address</Todo>
          {', '}<Todo>company or registration number, and GSTIN if registered</Todo>.
        </p>
      </section>
    </Legal>
  );
}
