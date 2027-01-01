/// <reference types="node" />
import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { paths, render } from './entry-server';
import { appStore, pageFor, pages } from './site';

describe('website pages', () => {
  it.each(paths)('%s has one h1, its own title, and only pictures and files that exist', (path) => {
    const html = render(path);
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(paths.filter((other) => pages[other].title === pages[path].title)).toEqual([path]);
    const files = [...html.matchAll(/(?:src|srcSet)="([^"]+)"/gi)].flatMap(([, set]) => set.split(', ').map((entry) => entry.split(' ')[0]));
    expect(files).not.toHaveLength(0);
    for (const file of files) expect(existsSync(`public${file}`), file).toBe(true);
  });

  it('sends both buttons to the App Store listing', () => {
    expect(render('/').split(`href="${appStore}"`)).toHaveLength(3);
  });

  it('knows each address with or without a last slash or .html, and shows home for anything else', () => {
    expect(pageFor('/privacy/')).toBe('/privacy');
    for (const path of paths) expect(pageFor(path === '/' ? '/index.html' : `${path}.html`)).toBe(path);
    expect(pageFor('/')).toBe('/');
    expect(pageFor('/constructor')).toBe('/');
    expect(pageFor('/no-such-page')).toBe('/');
  });
});
