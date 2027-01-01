import { renderToStaticMarkup } from 'react-dom/server';
import App from './App';
import { pages, type Page, type PagePath } from './site';

export { appStore, notFound, origin, pages } from './site';
export const render = (page: Page) => renderToStaticMarkup(<App page={page} />);
export const paths = Object.keys(pages) as PagePath[];
