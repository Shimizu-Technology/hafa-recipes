import Home from './pages/Home';
import Privacy from './pages/Privacy';
import Support from './pages/Support';
import Terms from './pages/Terms';
import DeleteAccount from './pages/DeleteAccount';
import type { PagePath } from './site';

const content = { '/': Home, '/support': Support, '/privacy': Privacy, '/terms': Terms, '/delete-account': DeleteAccount };

/** Links are ordinary links: each address is its own HTML file, built by scripts/prerender.mjs. */
export default function App({ page }: { page: PagePath }) {
  const Page = content[page];
  return (
    <>
      <a href="#main" className="skip">Skip to content</a>
      <header className="site-header">
        <div className="wrap">
          <a href="/" className="logo"><img src="/icon.png" alt="" width="40" height="40" />Håfa Recipes</a>
          <a href="/support" className="nav-link" aria-current={page === '/support' ? 'page' : undefined}>Support</a>
        </div>
      </header>
      <main id="main" tabIndex={-1}><Page /></main>
      <footer className="site-footer">
        <div className="wrap">
          <a href="/privacy">Privacy</a>
          <a href="/terms">Terms</a>
          <a href="/support">Support</a>
          <a href="/delete-account">Delete account</a>
          <span>Shimizu Technology, Guam</span>
        </div>
      </footer>
    </>
  );
}
