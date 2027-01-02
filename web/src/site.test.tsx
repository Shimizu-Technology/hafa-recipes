/// <reference types="node" />
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { paths, render } from './entry-server';
import { appStore, notFound, pageFor, pages } from './site';

describe('website pages', () => {
  it.each(paths)('%s has one h1, its own title, and only pictures and files that exist', (path) => {
    const html = render(path);
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(paths.filter((other) => pages[other].title === pages[path].title)).toEqual([path]);
    const files = [...html.matchAll(/(?:src|srcSet)="([^"]+)"/gi)].flatMap(([, set]) => set.split(', ').map((entry) => entry.split(' ')[0]));
    expect(files).not.toHaveLength(0);
    for (const file of files) expect(existsSync(`public${file}`), file).toBe(true);
  });

  it('offers the App Store listing in the header of every page, twice more on Home, and in Safari’s own banner', () => {
    const links = (path: Parameters<typeof render>[0]) => render(path).split(`href="${appStore}"`).length - 1;
    expect(links('/')).toBe(3);
    for (const path of [...paths.filter((other) => other !== '/'), '/404'] as const) expect(links(path), path).toBe(1);
    expect(readFileSync('index.html', 'utf8')).toContain(`content="app-id=${appStore.match(/id(\d+)$/)![1]}"`);
  });

  it('knows each address with or without a last slash or .html, and says so for anything else', () => {
    expect(pageFor('/privacy/')).toBe('/privacy');
    for (const path of paths) expect(pageFor(path === '/' ? '/index.html' : `${path}.html`)).toBe(path);
    expect(pageFor('/')).toBe('/');
    for (const path of ['/constructor', '/no-such-page']) expect(pageFor(path)).toBe('/404');
    expect(render('/404')).toContain('href="/"');
    expect(notFound.title).toContain('not found');
  });

  it('says on every page about deleting an account that other Håfa apps are included', () => {
    for (const app of ['Håfa Recipes', 'Håfa Baby', 'Håfa Workouts']) expect(render('/delete-account')).toContain(app);
    expect(render('/privacy')).toContain('Håfa Baby and Håfa Workouts');
    expect(render('/support')).toContain('every Håfa app');
  });
});
