import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
  entry.isDirectory() ? files(join(dir, entry.name)) : /\.tsx$/.test(entry.name) && !/\.test\./.test(entry.name) ? [join(dir, entry.name)] : []);

// While a touchable that wraps a scroll view has the touch, iOS turns that scroll view's scrolling off.
// A page or sheet wrapped in one can't be scrolled from the gap between its cards; TapOutside can't wrap.
it('keeps touchables from wrapping the pages and sheets that scroll', () => {
  const root = join(import.meta.dirname, '..');
  const wrapped = [...files(join(root, 'app')), ...files(join(root, 'components'))].filter((file) => {
    const source = readFileSync(file, 'utf8');
    if (!/<(ScrollView|FlatList|FlashList|SectionList)\b/.test(source)) return false;
    return /<TouchableWithoutFeedback\b|onPress=\{\(?\w+\)? => \w+\.stopPropagation\(\)\}/.test(source);
  }).map((file) => file.slice(root.length + 1));
  expect(wrapped).toEqual([]);
});
