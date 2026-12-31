import { readFileSync, readdirSync } from 'node:fs';
import { expect, it } from 'vitest';

const root = new URL('../', import.meta.url);
const files = ['app', 'components', 'contexts', 'hooks', 'lib'].flatMap((dir) =>
  readdirSync(new URL(dir, root), { recursive: true })
    .filter((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))
    .map((name) => `${dir}/${name}`));

it('draws every icon through components/Icon, which keeps bare glyphs out of VoiceOver', () => {
  expect(files.length).toBeGreaterThan(80);
  const direct = files.filter((file) => readFileSync(new URL(encodeURI(file).replaceAll('[', '%5B').replaceAll(']', '%5D'), root), 'utf8').match(/from ['"]@expo\/vector-icons/));
  expect(direct).toEqual(['components/Icon.tsx']);
});
