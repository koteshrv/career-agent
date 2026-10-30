import { Link } from 'react-router-dom';
import { Page, PageHeader } from '../components/ui/page';
import { EXTENSION_STORE_URL } from '../lib/extensionBridge';

const a = 'text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground';

/** Install page: the Chrome Web Store listing, then sign in. */
export function Extension() {
  return (
    <Page>
      <PageHeader title="Install the extension" description="The CareerAgent extension fills application forms from your profile and saves jobs from sites like LinkedIn." />
      <ol className="mt-6 list-decimal space-y-3 pl-5 text-sm text-muted-foreground marker:text-foreground">
        <li>Open the <a href={EXTENSION_STORE_URL} target="_blank" rel="noreferrer" className={a}>CareerAgent extension on the Chrome Web Store</a> and click <strong className="text-foreground">Add to Chrome</strong>.</li>
        <li>Open the extension from the puzzle-piece menu and choose <strong className="text-foreground">Sign in</strong>. It opens CareerAgent; sign in here if asked and it connects itself.</li>
      </ol>
      <p className="mt-6 text-sm text-muted-foreground">The Chrome Web Store keeps it up to date.</p>
      <h2 className="mt-8 text-lg font-medium text-foreground">Privacy</h2>
      <p className="mt-2 text-sm text-muted-foreground">
        The extension fills forms and stops; nothing is submitted for you. Sharing job postings with the public index is off until you turn it on. Details are in the{' '}
        <Link to="/privacy" className={a}>privacy policy</Link>. Searching from an AI assistant instead? See <Link to="/mcp" className={a}>MCP</Link> and <Link to="/chatgpt" className={a}>ChatGPT</Link>. Trouble installing? <Link to="/report" className={a}>Tell us</Link>.
      </p>
    </Page>
  );
}
