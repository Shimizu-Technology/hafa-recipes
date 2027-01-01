import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';

const root = join(import.meta.dirname, '..');
const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
  entry.isDirectory() ? files(join(dir, entry.name)) : /\.tsx$/.test(entry.name) && !/\.test\./.test(entry.name) ? [join(dir, entry.name)] : []);

// While a touchable that wraps a scroll view has the touch, iOS turns that scroll view's scrolling off, so a drag from
// the gap between two cards does nothing. TapOutside sits beside a sheet, so it can't do that.
function wrapped(name, text) {
  const source = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX), found = [];
  const visit = (node, touchable) => {
    let around = touchable;
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = (ts.isJsxElement(node) ? node.openingElement : node).tagName.getText(source);
      if (touchable && /(ScrollView|FlatList|FlashList|SectionList)$/.test(tag)) found.push(`${name}: ${touchable} around ${tag}`);
      // A sheet of its own inside a page starts again: nothing outside a Modal can hold its touches.
      around = tag === 'Modal' ? null : /^(Touchable\w+|(\w+)?Pressable|PressScale)$/.test(tag) ? tag : touchable;
    }
    ts.forEachChild(node, (child) => visit(child, around));
  };
  visit(source, null);
  return found;
}

it('sees a touchable around a scroll view, however deep', () => {
  expect(wrapped('a', '<Pressable onPress={close}><View>{open && <Animated.ScrollView />}</View></Pressable>')).toEqual(['a: Pressable around Animated.ScrollView']);
  expect(wrapped('a', '<View><TapOutside onPress={close} /><ScrollView><Pressable onPress={go} /></ScrollView></View>')).toEqual([]);
});

it('lets every page and sheet scroll from a blank spot', () => {
  expect([...files(join(root, 'app')), ...files(join(root, 'components'))].flatMap((file) => wrapped(file.slice(root.length + 1), readFileSync(file, 'utf8')))).toEqual([]);
});
