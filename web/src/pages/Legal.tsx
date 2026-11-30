import { Link } from 'react-router-dom';
import { FRONT_DOOR } from '../components/SiteFooter';
import { Page, PageHeader } from '../components/ui/page';
import { LEGAL, isUnfilled, type LegalField } from '../config/legal';

/**
 * Privacy, Terms, Refunds, Shipping and Contact. Everything here is written from what the hosted
 * service actually does (career-agent-api: src/saas/* and schema.sql) — if a behaviour changes
 * there, change the matching sentence here. Business details come from src/config/legal.ts.
 */

const a = 'text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground';

const filled = (k: LegalField) => !isUnfilled(LEGAL[k]);

/** One business detail from src/config/legal.ts. An unfilled one renders nothing, so wrap it in <If> or a `filled()` check. */
function F({ k }: { k: LegalField }) {
  return filled(k) ? <>{LEGAL[k]}</> : null;
}

/** Its children only once every named detail is filled in: a missing detail drops its sentence instead of printing a placeholder. */
function If({ k, children }: { k: LegalField[]; children: React.ReactNode }) {
  return k.every(filled) ? <>{children}</> : null;
}

/** An email address from the config, as a mailto link. */
function Email({ k }: { k: 'supportEmail' | 'privacyEmail' | 'securityEmail' | 'grievanceOfficerEmail' }) {
  return <a className={a} href={`mailto:${LEGAL[k]}`}>{LEGAL[k]}</a>;
}

/** The business that runs CareerAgent, as far as legal.ts names it. */
function Operator() {
  if (!filled('entityName')) return <>the CareerAgent team (business details on request at <Email k="supportEmail" />)</>;
  return <><F k="entityName" /><If k={['entityType']}> (<F k="entityType" />)</If><If k={['registeredAddress']}>, <F k="registeredAddress" /></If></>;
}

function Grievance() {
  return <>our grievance officer<If k={['grievanceOfficerName']}>, <F k="grievanceOfficerName" />,</If> at <Email k="grievanceOfficerEmail" /></>;
}

function Updated() {
  return (
    <p className="mt-8 text-xs text-muted-foreground">
      <If k={['effectiveDate']}>Effective <F k="effectiveDate" />. </If>We will say so on this page when it changes, and
      email account holders before any change that affects them.
    </p>
  );
}

function Legal({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  return (
    <Page>
      <PageHeader title={title} description={description} />
      <div className="space-y-9 text-sm leading-relaxed text-muted-foreground [&_h2]:text-lg [&_h2]:font-medium [&_h2]:text-foreground [&_h3]:mt-4 [&_h3]:font-medium [&_h3]:text-foreground [&_p]:mt-3 [&_ul]:mt-3 [&_ul]:space-y-2 [&_li]:list-disc [&_li]:ml-5 [&_strong]:font-medium [&_strong]:text-foreground">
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
          <li>You can browse and search jobs without an account. Your profile, pipeline, match scores, drafts and saved answers need one: they are kept in your account, so every device you sign in on shows the same.</li>
          <li>An account stores your email address, your profile, your pipeline, the match scores for you, your drafts and saved answers, any resumes or documents you choose to keep, and your billing records. What you write yourself (your profile, notes, drafts and answers) is encrypted on our servers.</li>
          <li>Signing in with Google gives us only your name, email address, profile picture and Google account ID, and we use them only for your account.</li>
          <li>AI features read only what each feature needs (see <a className={a} href="#ai">AI features</a>). The AI gets your resume’s text, not the file; a resume PDF is stored, encrypted, only if you keep it in your account. Up to 6,000 characters of the resume text are stored with your account profile and used only to compute the matching embedding (also sent to the embedding model provider), deletable by deleting your account.</li>
          <li>We never sell your data, show ads, or apply to jobs for you.</li>
          <li>The code is public (<a className={a} href="https://github.com/koteshrv/career-agent" target="_blank" rel="noreferrer">github.com/koteshrv/career-agent</a>), so you can check what it does. A copy you run yourself keeps its data on your own computer; this policy is about the hosted service, apart from <a className={a} href="#selfhost">what a self-hosted copy sends us</a>.</li>
          <li>You can see, correct and delete your data. Deleting your account removes your access immediately; we erase its data within 90 days (kept only for fraud and billing checks until then, never used otherwise), except invoices, which tax law makes us keep.</li>
        </ul>
      </section>

      <section>
        <h2>Who we are</h2>
        <p>
          The hosted CareerAgent at this domain is run by <Operator />. We decide why and how your personal data is processed, which makes us the data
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
          Job search and filters work without signing in. Your profile, pipeline, follow-ups, match scores and drafts
          need an account, where they are kept (see below). Without one, the app keeps only display preferences, such as
          the theme, and a random anonymous visitor ID (see below), in your browser's local storage. If this browser still holds a profile or pipeline saved before
          accounts kept them, it stays there until you sign in; it is then moved into your account and deleted from the
          browser. You can erase it sooner from <Link to="/settings#data" className={a}>Settings</Link>.
        </p>
        <p>
          Before the job index answers a browser, Cloudflare Turnstile checks that it is not a bot. Passing gives this
          tab a short-lived token, kept in session storage, that the index accepts. Client IP addresses are never stored
          as addresses: when one is needed — to tell reporters of a bad posting apart, or to rate-limit abuse — it is
          first hashed with HMAC-SHA256 under a secret only the server holds.
        </p>
        <p>
          To count how many different people visit and where from, the site sends a random anonymous visitor ID, created
          in your browser and not linked to your name or email, with basic usage events (such as a page visit or a search).
          With each event we record the approximate location Cloudflare derives from your connection (country, state or
          region, and city), not your IP address. A visit also notes which site or campaign link brought you (the utm_ tags in the link, or the referring site's name only, never its full address). These records are deleted after 90 days. The ID and the events are not
          sent if your browser's Do Not Track setting is on, and you can clear the ID any time by clearing this site's
          browser storage.
        </p>
        <p>
          When you create an account, we also keep with it where you first came from: the same campaign tag or referring site's
          name (never its full address) from your first visit, and the page you landed on (its path only, no search terms). It
          stays on your account record, not in the 90-day events, until your account is erased, and is used only to see which
          links and sites bring in sign-ups. It is not sent if your browser's Do Not Track setting is on.
        </p>
      </section>

      <section>
        <h2>What an account stores, and why</h2>
        <h3>Identity — to sign you in</h3>
        <p>
          Your email address, whether it is verified, and how you signed in (email code, Google or GitHub). Signing in
          with Google or GitHub also stores that provider's user id for you, and the display name and avatar URL it
          returns. We ask those providers for your basic profile and email address, nothing else; see{' '}
          <a className={a} href="#google">Signing in with Google or GitHub</a>.
        </p>
        <h3>Sessions — to keep you signed in safely</h3>
        <p>
          One httpOnly cookie, good for 30 days and refreshed while you use the site. The server stores a SHA-256 hash
          of the cookie's value, never the value itself, with the session's expiry, your browser's user-agent string and
          an HMAC hash of the IP address it was created from, so you can tell your sessions apart and we can spot stolen
          ones. Sign-in codes sent by email are stored only as an HMAC, expire in ten minutes, and are deleted once used.
        </p>
        <h3>Your profile, pipeline, drafts and saved answers — so every device shows the same</h3>
        <p>
          The profile you fill in (name, contact details and links, work history, education, work authorization, your
          job-search details, the optional equal-opportunity answers, your search defaults and the postings you pin to
          For you), your pipeline (for each posting: company, title, link, stage, dates, notes and any contact you
          add), the drafts you generate (the latest 24) and the answers you save for application forms. Everything you
          write in these is encrypted with AES-256-GCM before it is stored. A pipeline entry's stage and dates and the
          CareerAgent job id it belongs to are kept unencrypted, so the service can sort and count them. The browser
          extension keeps its own copy on your computer until a later version of it uses your account instead.
        </p>
        <h3>Matching profile — to find and score jobs for you</h3>
        <p>
          A summary of your profile: headline, summary, skills, target roles, locations, excluded terms, country, minimum
          match score and whether push alerts are on. The server scores new postings against it (on Pro) and keeps the
          resulting match scores for 90 days. Scores you ask for with Evaluate with AI are kept with them, with the
          reasons, until you delete your account, so they and For you are the same on every device. To rank postings it
          also keeps an embedding (a list of numbers) of your headline, summary, target roles and skills, plus a bounded
          excerpt of your resume text (up to 6,000 characters stored, the first ~2,000 used for matching), made by an AI model. This bounded excerpt is stored with
          your account profile and used only to compute the matching embedding (also sent to the embedding model provider),
          deletable by deleting your account. If you fill them in, the profile also holds your job-search details: current and
          expected CTC, notice period, cities, work mode, experience, graduation year and where you are open to working.
          Your expected CTC is used in match scoring, compared with a posting's stated pay; your current CTC is not.
          Cover letters, cold emails and tailored resumes never include your pay. The browser extension's answer drafts
          can use both, so an answer to "What is your expected CTC?" can fill it in. Voluntary equal-opportunity answers are not part of the
          matching profile and are never sent to the AI; they are kept only in your encrypted profile, for filling in
          application forms.
        </p>
        <h3>Resumes and generated documents — only if you upload or save them</h3>
        <p>
          Resumes you upload (up to ten) and the text your browser read from them, and
          tailored resumes or cover letters you choose to save (the latest five, each deleted
          after 90 days). The PDF files are encrypted (AES-256-GCM) and stored on our own server in India; the resume text (and the sections you fill in
          for tailoring) is kept in our database beside them. Your stored resumes' text is used for AI answers and tailored resumes, and is
          processed by our AI features as described below. You can download or delete any of them at any time, and
          deleting your account deletes them all.
        </p>
        <h3>Push notifications — only if you turn them on</h3>
        <p>
          If you allow notifications, your browser gives us a push address and keys, which we store to send you match
          alerts. Each alert lists the company, title and score of your best new matches, and reaches you encrypted
          through your browser's own push service (Google's, for Chrome). Turning notifications off, or your browser
          revoking them, deletes that subscription.
        </p>
        <h3>Match alerts by email and Telegram — Pro, only if you turn them on</h3>
        <p>
          <strong>Email digest.</strong> Off by default. On Pro you can turn it on in Settings, weekly (Mondays) or
          daily. It is one email to your account address listing the company, title, score and link of your new matches,
          sent through Resend. Every digest carries a one-click unsubscribe link, which turns it off without signing in;
          you can also turn it off in Settings. We store only the setting and which matches were emailed.
        </p>
        <p>
          <strong>Telegram.</strong> Opt-in, on Pro. When you connect Telegram and tap Start, we store your Telegram chat
          id, your Telegram username if you have one, and when you connected. After each match run we send that chat the
          same alert as the push notification. The messages go through Telegram's servers and are subject to Telegram's
          own privacy policy. Disconnect any time in Settings or by sending /stop to the bot; either deletes the chat id,
          and so does blocking the bot or deleting your account.
        </p>
        <h3>Billing — to take payment and meet tax law</h3>
        <p>
          If you subscribe: the subscription's status, plan, interval, currency, amount and period dates, and one row
          per invoice (the payment provider's invoice id, amount, currency, status and a link to their receipt). Card
          numbers, UPI handles and bank details never reach our servers: Razorpay takes the payment on its own pages and
          tells us only whether it succeeded.
        </p>
        <h3>Processing logs — to meter AI credits and fix problems</h3>
        <p>
          Each AI request writes one row recording the feature used, the model, how much it used, the token counts, an
          estimated cost and whether it succeeded. That row holds no prompt, profile, resume text or generated output.
        </p>
        <h3>Referrals — only if you sign up through an invite link</h3>
        <p>
          Each account gets an invite code. When someone creates an account through a link, we store who invited
          whom, when, whether bonus credits were granted (and if not, which rule stopped them), and a keyed hash of the
          new account's IP address, compared with the inviter's session IP hashes to stop people inviting themselves.
          The invite code you arrived with waits in your browser for up to 30 days. Deleting either account deletes the
          referral record.
        </p>
      </section>

      <section id="google">
        <h2>Signing in with Google or GitHub</h2>
        <p>
          Signing in with Google or GitHub is optional: a code sent to your email address works just as well.
        </p>
        <h3>What we receive from Google</h3>
        <p>
          We ask Google for three scopes only: <strong>openid</strong>, <strong>email</strong> and{' '}
          <strong>profile</strong>. From them CareerAgent receives your name, your email address, your profile picture
          URL and your Google account ID. We use the email address only if Google says it is verified. We do not ask
          for access to Gmail, Drive, Calendar, Contacts or any other Google data, and we do not keep Google's access
          token: it is used once, to read those four details, and then discarded.
        </p>
        <h3>What we receive from GitHub</h3>
        <p>
          We ask GitHub for the <strong>read:user</strong> and <strong>user:email</strong> scopes, and read your GitHub
          user ID, your name (or username), your avatar URL and your primary verified email address. Nothing from your
          repositories.
        </p>
        <h3>What it is used for</h3>
        <p>
          Only to create your CareerAgent account and sign you in to it. The account ID links your Google or GitHub
          sign-in to your account, the email address becomes your account's address, and the name and picture are shown
          in the account menu.
        </p>
        <h3>What we never do with it</h3>
        <ul>
          <li>We do not sell it.</li>
          <li>We do not use it for advertising, and we show no ads.</li>
          <li>We do not use it to train AI models, ours or anyone else's, and we do not send it to our AI provider.</li>
          <li>We do not share it with anyone except the processors listed under <a className={a} href="#processors">Who else processes your data</a>, only so they can provide their service to us, or where the law requires it.</li>
        </ul>
        <p>
          CareerAgent's use and transfer of information received from Google APIs to any other app will adhere to the{' '}
          <a className={a} href="https://developers.google.com/terms/api-services-user-data-policy" target="_blank" rel="noreferrer">
            Google API Services User Data Policy
          </a>
          , including the Limited Use requirements.
        </p>
        <h3>Revoking access and deleting your account</h3>
        <p>
          You can remove CareerAgent's access at any time in your Google Account, under Security › Third-party access
          (<a className={a} href="https://myaccount.google.com/connections" target="_blank" rel="noreferrer">myaccount.google.com/connections</a>),
          or on GitHub under Settings › Applications › Authorized OAuth Apps. Revoking access stops future sign-ins with
          that provider but does not delete your CareerAgent account or what it holds: delete the account from{' '}
          <Link to="/account" className={a}>Account</Link>, which ends access immediately, or ask us at <Email k="supportEmail" />.
          Deleting the account erases the name, email address, picture URL and account ID we received within 90 days, as set out
          under <a className={a} href="#rights">Your rights</a>.
        </p>
      </section>

      <section id="ai">
        <h2>AI features</h2>
        <p>
          Job match evaluations, drafts (cover letters, cold emails, referral requests and tailored resumes), AI answers to application
          questions and resume import run on our AI services. Each plan has
          a monthly pool of AI credits, listed on <Link to="/pricing" className={a}>Pricing</Link>. Each
          request carries what the feature needs: the job posting, your profile (without the equal-opportunity
          answers), the text of your stored resume for AI answers and tailored resumes, the text your browser extracted
          from a resume for resume import, or only a form's field labels when the extension asks which profile field
          fills which box. The resume file itself is never sent to the AI. Prompts are not logged. What the AI returns
          is kept only where it belongs to your account: your match scores, and the drafts you generate (encrypted).
        </p>
        <p>
          AI output is a suggestion. CareerAgent never sends an application, an email or a message for you.
        </p>
      </section>

      <section id="processors">
        <h2>Who else processes your data, and where</h2>
        <ul>
          <li><strong>An AI service provider</strong> — runs the AI features. United States.</li>
          <li><strong>Cloudflare</strong> — hosts this site and carries traffic to the API, runs the Turnstile bot check, tells the pricing page your country, and counts page views with its cookieless Web Analytics (aggregate numbers, no identifiers). Global network.</li>
          <li><strong>Resend</strong> — delivers sign-in codes and, if you turn it on, the match digest. It sees your email address and the message. Every email comes from notifications@careeragent.fyi, and replies go to <Email k="supportEmail" />. United States.</li>
          <li><strong>Razorpay</strong> — takes payments and issues receipts, under its own privacy policy. India.</li>
          <li><strong>Telegram</strong> — only if you connect Telegram alerts: it carries the alert messages to your chat, under its own privacy policy. It sees your chat id and the message. Global network.</li>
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
          statistics. It identifies itself with a random id and a hashed IP, never your name or email. If you sign it in
          to your account, its AI requests run as you, on your AI credits, exactly as described above.
        </p>
        <p>
          <strong>Anonymous stats.</strong> The extension's "Share anonymous stats" setting is on by default and you can turn it off
          at any time in the extension's Settings. While it is on, it sends the web address of a job posting when you save it or
          a submitted application is confirmed, and the company name when you open a job, so we can show how quickly companies
          respond. It never sends your profile, resume, answers or what you typed in a form.
        </p>
        <p>
          <strong>Autofill reports.</strong> When you use the CareerAgent extension while signed in, it sends us a small report of application form fields it could not fill or had to map with AI: the website's address (host and path, without query parameters or identifiers), the form platform, the question text, the field's type, name, id and option labels, and, for AI-mapped fields, which profile key was chosen. It never sends what you typed or selected, your profile, resume, saved answers or email address. We use these reports only to improve autofill and keep them with counts, not linked to your account. You can turn this off at any time in the extension's popup or Settings (Help improve autofill).
        </p>
      </section>

      <section>
        <h2 id="selfhost">Self-hosted copies</h2>
        <p>
          CareerAgent's code is open source, and anyone can run their own copy with <code>docker compose up</code>. A copy
          you run keeps your resume, jobs and searches on your own computer and uses the AI you set up there. We hold none of it,
          and this policy does not apply to the data in your copy.
        </p>
        <p>
          <strong>What a self-hosted server sends us.</strong> Both the server and the extension send anonymous stats by default, and
          each has its own off switch. The server sends nothing about your jobs, resume, AI or searches. It makes one request a
          week to <code>api.careeragent.fyi/v1/telemetry/selfhost</code> with:
        </p>
        <ul>
          <li>a random install id, made at install and not linked to you or your machine;</li>
          <li>the CareerAgent version;</li>
          <li>which kind of AI you use (<code>gemini</code>, <code>openai_compat</code>, <code>anthropic</code> or <code>none</code>), never the key, URL or model;</li>
          <li>the number of boards you crawl, the number of open jobs in your database, and the number of crawl runs in the last 7 days.</li>
        </ul>
        <p>
          The receiving API stores no IP address; it keeps only a salted hash for rate limiting. Turn it off by setting <code>TELEMETRY=off</code> in
          the server's <code>.env</code>, then <code>docker compose up -d</code>.
        </p>
        <p>
          <strong>The extension</strong>, in every mode including Local server and own-key, sends the following to our stats API at
          <code> api.careeragent.fyi</code> (never to your own server) while <em>Share anonymous stats</em> is on, which it is by default: the web
          address of a job posting and <code>SAVED</code> or <code>APPLIED</code> when you save a job or the application system confirms an
          application, and the company name as a URL slug when you open a company in the side panel. No sign-in or profile is attached,
          but our API sees your IP address and the timing, so this is your saved and applied job history as a list of anonymous events. Turn it off in the
          extension under Settings, <em>Share anonymous stats</em>.
        </p>
      </section>

      <section>
        <h2>How long we keep it</h2>
        <ul>
          <li>Account, profile, matching profile and subscription: for as long as your account exists.</li>
          <li>Pipeline and saved answers: until you delete them or your account.</li>
          <li>Drafts: the latest 24; older ones are deleted.</li>
          <li>Match scores: 90 days for background matches; the ones you ask for until you delete your account.</li>
          <li>Stored resumes: until you delete them or your account. Saved documents: 90 days at most.</li>
          <li>Processing logs (the AI request log): for as long as your account exists.</li>
          <li>Sessions: until they expire or you sign out, 30 days at most.</li>
          <li>Sign-in codes: ten minutes.</li>
          <li>A deleted account's data: up to 90 days after deletion, kept only for fraud and billing checks and never used otherwise, then erased.</li>
          <li>Invoices: kept after deletion, detached from your account, {filled('invoiceRetention') ? <>for <F k="invoiceRetention" />, as tax law requires</> : <>for as long as tax law requires</>}.</li>
        </ul>
      </section>

      <section id="rights">
        <h2>Your rights</h2>
        <ul>
          <li><strong>Access.</strong> Ask for a summary of the personal data we hold about you and who we share it with.</li>
          <li><strong>Correction and completion.</strong> Edit your profile yourself, or ask us to correct anything else.</li>
          <li><strong>Erasure.</strong> Delete your account from <Link to="/account" className={a}>Account</Link>. Access ends immediately: it cancels any subscription, ends every session and sign-in, and frees your email address. We erase the data within 90 days: your stored resumes and documents, then your user record with its sign-in identities, profile and its embedding, pipeline, drafts, saved answers, match scores, push subscriptions, AI request log and AI credit usage. Until then it is kept only for fraud and billing checks and never used otherwise. Only invoices are kept after that, detached from you.</li>
          <li><strong>Withdraw consent.</strong> Turn push alerts off, delete your account, or ask us to stop any processing that relies on your consent. Withdrawing does not undo what was done before.</li>
          <li><strong>Nomination.</strong> Name someone who can exercise these rights for you if you die or become unable to; tell us who at <Email k="privacyEmail" />.</li>
          <li><strong>Grievances.</strong> Complain to <Grievance />.<If k={['grievanceResponseTime']}> We respond within <F k="grievanceResponseTime" />.</If></li>
          <li><strong>The Data Protection Board.</strong> If we do not resolve your grievance, you can complain to the Data Protection Board of India.</li>
        </ul>
        <p>
          Write to <Email k="privacyEmail" /> from the address on your account for any of these. We honour them for
          everyone, wherever you live. Your browser holds none of your account's data; the extension keeps its own copy
          until you clear it there. Anything this browser kept from before accounts held it can be erased from{' '}
          <Link to="/settings#data" className={a}>Settings</Link>.
        </p>
      </section>

      <section>
        <h2>Cookies</h2>
        <p>
          One cookie, set only after you sign in, which keeps you signed in. No advertising or tracking cookies, so there
          is no consent banner. We count page views with Cloudflare Web Analytics: aggregate, cookie-free statistics
          without personal identifiers, used only to see which pages get read. The app keeps display preferences (theme, palette, hints you dismissed) in your browser's
          local storage; your personal data is in your account.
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
          These terms are between you and <Operator />, which operates CareerAgent. Using the site means you accept them. If you do not, do not use it. You must be 18 or older to
          create an account.
        </p>
      </section>

      <section>
        <h2>What CareerAgent is</h2>
        <p>
          A job search tool. It indexes postings published on company career sites and applicant tracking systems,
          helps you track applications, and — on the paid plan (Pro) — scores postings against your profile and drafts
          application material with AI. We are not an employer, a recruiter or an agency. We do not submit applications
          for you, and we have no say in who gets hired.
        </p>
      </section>

      <section>
        <h2>Free and Pro</h2>
        <ul>
          <li><strong>Free.</strong> Search, filters, pipeline, follow-ups, profile and export. No account needed, no payment, no time limit. With an account, Free also includes a few AI credits each month.</li>
          <li><strong>Pro.</strong> Everything in Free with 200 AI credits for each pass, for the AI features you run yourself: match scores, cover letters, cold emails, referral requests, tailored resumes and answers to application questions in the extension. Pro also includes instant alerts on new job matches. Pro is a 30-day pass for ₹149; a Plus pass bought earlier stays on until it ends.</li>
          <li>Every plan has one monthly pool of AI credits, and each AI action spends its share: half a credit per job match evaluation, per cover letter, cold email or referral request and per resume import, three per tailored resume (AI chat edits on that draft are included), and a quarter of a credit per application question the extension answers. The <Link to="/pricing" className={a}>Pricing</Link> page lists the current credits for each plan.</li>
          <li>Credits reset at the start of each monthly period (the 1st of the month on Free, the billing date on paid plans) and do not roll over. 3-month and one-time periods get the credits each month, not all at once.</li>
          <li>A failed AI request costs nothing: whatever it reserved is returned automatically.</li>
          <li>A paid plan is for one person. Do not share an account.</li>
        </ul>
      </section>

      <section>
        <h2>Payment, renewal and cancellation</h2>
        <p>
          The pass is prepaid: you pay once through Razorpay, at the price shown at checkout, for 30 days. Nothing renews
          automatically and we never store a mandate on your card or UPI app. When the pass ends your account moves to
          Free; buy another any time. <F k="taxWording" />.
        </p>
        <p>
          <strong>No refunds once used.</strong> A pass starts working as soon as it is paid, so it is not refundable once
          you have used it. A payment taken twice for the same period is refunded in full. The{' '}
          <Link to="/refund" className={a}>cancellation and refund policy</Link> has the details.
        </p>
        <p>
          If we change the price, it applies to passes bought after the change; a pass you have paid for is never repriced.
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
        <p>
          The software's code is open source under its own licences (AGPL-3.0, and MIT for the extension), and you may run your
          own copy. These terms cover the hosted service and its job index, not a copy you run yourself.
        </p>
      </section>

      <section>
        <h2>Using it fairly</h2>
        <ul>
          <li>Do not scrape, bulk-download or resell the index, or use it to build a competing database.</li>
          <li>Do not try to get round the AI credits, the rate limits or the bot check, or share credentials.</li>
          <li>Do not use the AI features to impersonate someone, to produce false claims about qualifications, or for anything illegal.</li>
          <li>Do not attack, overload or probe the service, or interfere with anyone else's use of it.</li>
        </ul>
      </section>

      <section>
        <h2>Suspension and ending the agreement</h2>
        <p>
          You can stop at any time: cancel your plan, or delete your account from{' '}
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
          account holders before a change that materially affects them.
          <If k={['governingLaw', 'jurisdiction']}> These terms are governed by <F k="governingLaw" />, and disputes go to <F k="jurisdiction" />.</If>
        </p>
      </section>
    </Legal>
  );
}

export function Refund() {
  return (
    <Legal
      title="Cancellation and refunds"
      description="The pass is prepaid with no auto-renewal. It is not refundable once used."
    >
      <section>
        <h2>Cancelling</h2>
        <p>
          There is nothing to cancel: the pass does not renew. Your plan works until the end of the period you paid for, and
          then your account moves to Free. Nothing is deleted.
        </p>
      </section>

      <section>
        <h2>Refunds</h2>
        <ul>
          <li><strong>No refunds once used.</strong> The pass starts working as soon as it is paid. Once you have used its AI credits, it is not refundable.</li>
          <li><strong>Charged in error</strong>, such as twice for the same period, is always refunded in full.</li>
        </ul>
        <p>
          For a payment taken in error, email <Email k="supportEmail" /> from the address on your account, with the payment
          reference from your receipt. An approved refund goes back to the original payment method through Razorpay.
        </p>
      </section>

      <section>
        <h2>Prices and tax</h2>
        <p>
          The pass lasts 30 days; its price is shown on the Pricing page and at checkout. <F k="taxWording" />.
          <If k={['entityName']}> Billed by <F k="entityName" />.</If>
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
          CareerAgent Pro is an online prepaid pass. There are no physical goods and no shipping charges. Your
          plan is switched on for your account as soon as the payment is confirmed, usually within a minute, and a receipt is
          emailed to the address on your account.
        </p>
        <p>
          If your plan does not appear on your account within an hour of a successful payment, email{' '}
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
          Paid passes are sold and delivered by <Operator />. Questions go to <Email k="supportEmail" />.
        </p>
      </section>
    </Legal>
  );
}

/** A separate address for one topic, but only when it is not the support address already given at the top. */
function OwnAddress({ k, lead }: { k: 'privacyEmail' | 'securityEmail' | 'grievanceOfficerEmail'; lead: string }) {
  return LEGAL[k] && LEGAL[k] !== LEGAL.supportEmail ? <> {lead} <Email k={k} />.</> : null;
}

export function Contact() {
  return (
    <Legal
      title="Contact"
      description="How to reach a human, report a problem, or ask about your data."
    >
      <section>
        <h2>Email</h2>
        <p>
          <Email k="supportEmail" /><If k={['supportPhone']}> or <F k="supportPhone" /></If> reaches a person, for anything below.
          <If k={['supportResponseTime']}> We aim to answer within <F k="supportResponseTime" />.</If> For a question about
          your account or AI credits, write from the address you sign in with.
        </p>
      </section>

      <section>
        <h2>Bugs and ideas</h2>
        <p>
          Use <Link to="/report" className={a}>Report a problem</Link>: say what happened and the page you were on. CareerAgent is
          open source, so you can also open an issue or start a discussion on{' '}
          <a className={a} href={FRONT_DOOR} target="_blank" rel="noopener noreferrer">GitHub</a>. For a posting that is dead,
          closed or wrong, use the flag on the posting itself.
        </p>
      </section>

      <section>
        <h2>Your data and complaints</h2>
        <p>
          Ask by email for a copy of your data or a correction.<OwnAddress k="privacyEmail" lead="Privacy requests can also go to" /> You
          can delete the whole account yourself from <Link to="/account" className={a}>Account</Link> (the menu on your
          avatar, top right); what that removes is in the <Link to="/privacy" className={a}>privacy policy</Link>. Complaints
          go to our grievance officer<If k={['grievanceOfficerName']}>, <F k="grievanceOfficerName" />,</If> at the same
          address<OwnAddress k="grievanceOfficerEmail" lead="or" />; if we do not resolve yours, you can take it to the Data
          Protection Board of India.
        </p>
      </section>

      <section>
        <h2>Security</h2>
        <p>
          Report a vulnerability privately, never in a public issue: through{' '}
          <a className={a} href={`${FRONT_DOOR}/security/advisories/new`} target="_blank" rel="noopener noreferrer">GitHub's private reporting</a>,
          or by email.<OwnAddress k="securityEmail" lead="Security reports can also go to" />
          <If k={['securityResponseTime']}> We confirm within <F k="securityResponseTime" />.</If>
        </p>
      </section>

      <section>
        <h2>Business details</h2>
        <p>
          {filled('entityName') ? (
            <>
              <Operator />.<If k={['registrationNumber']}> Registration <F k="registrationNumber" />.</If>
            </>
          ) : (
            <>Our legal name, registered address and registration number are available on request by email.</>
          )}
        </p>
      </section>
    </Legal>
  );
}
