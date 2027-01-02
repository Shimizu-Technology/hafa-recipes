import Home from './pages/Home';
import Privacy from './pages/Privacy';
import Support from './pages/Support';
import Terms from './pages/Terms';
import DeleteAccount from './pages/DeleteAccount';
import NotFound from './pages/NotFound';
import { appStore, type Page } from './site';

const content = { '/': Home, '/support': Support, '/privacy': Privacy, '/terms': Terms, '/delete-account': DeleteAccount, '/404': NotFound };

/** Links are ordinary links: each address is its own HTML file, built by scripts/prerender.mjs. */
export default function App({ page }: { page: Page }) {
  const Content = content[page];
  return (
    <>
      <a href="#main" className="skip">Skip to content</a>
      <header className="site-header">
        <div className="wrap">
          <a href="/" className="logo"><img src="/icon.png" alt="" width="40" height="40" />Håfa Recipes</a>
          <nav aria-label="Main">
            <a href="/support" className="nav-link" aria-current={page === '/support' ? 'page' : undefined}>Support</a>
            <a href={appStore} target="_blank" rel="noopener noreferrer" className="get">Get the app</a>
          </nav>
        </div>
      </header>
      <main id="main" tabIndex={-1}><Content /></main>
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
