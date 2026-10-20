import { Link } from 'react-router-dom';
import { Page, PageHeader } from '../components/ui/page';

const a = 'text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground';
const RELEASES = 'https://github.com/koteshrv/career-agent-extension/releases';

/** Manual install while the Chrome Web Store review is pending. */
export function Extension() {
  return (
    <Page>
      <PageHeader title="Install the extension" description="The CareerAgent extension fills application forms from your profile and saves jobs from sites like LinkedIn. It is in Chrome Web Store review, so for now you install it by hand." />
      <ol className="mt-6 list-decimal space-y-3 pl-5 text-sm text-muted-foreground marker:text-foreground">
        <li>Open the <a href={RELEASES} target="_blank" rel="noreferrer" className={a}>extension releases on GitHub</a> and download the zip from the latest release.</li>
        <li>Unzip it. Keep the folder somewhere permanent: Chrome reads it from there every time.</li>
        <li>In Chrome, open <code className="text-foreground">chrome://extensions</code> and switch on <strong className="text-foreground">Developer mode</strong> (top right).</li>
        <li>Click <strong className="text-foreground">Load unpacked</strong> and select the unzipped folder.</li>
        <li>Open the extension from the puzzle-piece menu and choose <strong className="text-foreground">Sign in</strong>. It opens CareerAgent; sign in here if asked and it connects itself.</li>
      </ol>
      <p className="mt-6 text-sm text-muted-foreground">Once the Chrome Web Store approves it, it will move there and update itself. Until then, check the releases page for new versions.</p>
      <h2 className="mt-8 text-lg font-medium text-foreground">Privacy</h2>
      <p className="mt-2 text-sm text-muted-foreground">
        The extension fills forms and stops; nothing is submitted for you. Sharing job postings with the public index is off until you turn it on. Details are in the{' '}
        <Link to="/privacy" className={a}>privacy policy</Link>. Trouble installing? <Link to="/report" className={a}>Tell us</Link>.
      </p>
    </Page>
  );
}
