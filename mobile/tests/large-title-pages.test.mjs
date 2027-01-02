import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const pages = dir => readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
  entry.isDirectory() ? pages(join(dir, entry.name)) : entry.name.endsWith('.tsx') ? [join(dir, entry.name)] : []);

// React Native drops a wrapper that draws nothing. iOS then can't find the page's scroll view, and the large title stays
// over the rows instead of shrinking into the bar.
it('keeps the wrapper of every page that sets its own large title', () => {
  const found = pages(new URL('../app', import.meta.url).pathname).map(file => ({ file, source: readFileSync(file, 'utf8') }))
    .filter(({ source }) => source.includes('headerLargeTitleEnabled: true'));
  expect(found.length).toBeGreaterThanOrEqual(8);
  for (const { file, source } of found) expect(source, file).toMatch(/<(?:RN)?View collapsable=\{false\} style=/);
});

// iOS 26 draws no large title over a coloured background once the title can collapse, so sign-in would have none.
it('leaves the large title’s background clear on iOS 26 for the sign-in pages, as every other stack does', () => {
  const layout = readFileSync(new URL('../app/(auth)/_layout.tsx', import.meta.url), 'utf8');
  expect(layout).toContain("headerLargeStyle: { backgroundColor: liquidGlassHeader ? 'transparent'");
});
