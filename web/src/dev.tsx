import { createRoot } from 'react-dom/client';
import App from './App';
import { notFound, pageFor, pages } from './site';

const page = pageFor(window.location.pathname);
document.title = (page === '/404' ? notFound : pages[page]).title;
createRoot(document.getElementById('root')!).render(<App page={page} />);
