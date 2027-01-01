import { renderToString } from 'react-dom/server';
import App from './App';
import { pages, type PagePath } from './site';

export { origin, pages } from './site';
export const render = (page: PagePath) => renderToString(<App page={page} />);
export const paths = Object.keys(pages) as PagePath[];
