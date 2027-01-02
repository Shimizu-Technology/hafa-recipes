// Writes one HTML file per address after the Vite build, so the words, the picture and the link preview
// are there before any JavaScript runs. Netlify serves support.html at /support.
import { readFile, writeFile } from 'node:fs/promises';
import { notFound, origin, pages, paths, render } from '../node_modules/.prerender/entry-server.js';

const dist = new URL('../dist/', import.meta.url);
const template = await readFile(new URL('index.html', dist), 'utf8');
const escape = (text) => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');

/** Swap in text exactly once, so a changed template fails the build instead of shipping a blank page. */
function fill(html, from, to) {
  if (html.split(from).length !== 2) throw new Error(`index.html should contain ${from} once`);
  return html.replace(from, () => to);
}

for (const path of [...paths, '/404']) {
  const { title, description } = pages[path] ?? notFound;
  const url = origin + path;
  const head = [
    `<title>${escape(title)}</title>`,
    `<meta name="description" content="${escape(description)}" />`,
    path === '/404' ? '<meta name="robots" content="noindex" />' : `<link rel="canonical" href="${url}" />`,
    `<meta property="og:title" content="${escape(title)}" />`,
    `<meta property="og:description" content="${escape(description)}" />`,
    `<meta property="og:url" content="${url}" />`,
  ].join('\n    ');
  let html = fill(template, '<title>Håfa Recipes</title>', head);
  // The script only counts visits, so the pictures load ahead of it.
  html = fill(html, '<script type="module"', '<script type="module" fetchpriority="low"');
  html = fill(html, '<div id="root"></div>', `<div id="root">${render(path)}</div>`);
  const file = path === '/' ? 'index.html' : `${path.slice(1)}.html`;
  await writeFile(new URL(file, dist), html);
}
console.log(`Wrote ${paths.length} pages and 404.html`);
