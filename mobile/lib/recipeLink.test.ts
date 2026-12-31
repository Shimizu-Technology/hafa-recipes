import { describe, expect, it } from 'vitest';
import { recipeLinkFrom } from './recipeLink';

describe('recipeLinkFrom', () => {
  it.each([
    ['https://example.com/rice?x=1).', 'https://example.com/rice?x=1).'],
    ['  HTTP://Example.com/Rice ', 'HTTP://Example.com/Rice'],
    ['www.example.com/red-rice', 'https://www.example.com/red-rice'],
    ['example.co.uk', 'https://example.co.uk'],
    ['vm.tiktok.com/ZT1abc/', 'https://vm.tiktok.com/ZT1abc/'],
    ['Look at this! https://youtu.be/abc123, so good', 'https://youtu.be/abc123'],
    ['Try this (https://youtu.be/abc123)', 'https://youtu.be/abc123'],
    ['[Red rice](https://example.com/rice)', 'https://example.com/rice'],
    ['[https://youtu.be/abc123](https://youtu.be/abc123)', 'https://youtu.be/abc123'],
    ['https://example.com/rice?a[]=1&b=(2)', 'https://example.com/rice?a[]=1&b=(2)'],
    ['//www.youtube.com/watch?v=abc', 'https://www.youtube.com/watch?v=abc'],
    ['example.com/rice?ref=https://friend.example/profile', 'https://example.com/rice?ref=https://friend.example/profile'],
    ['<https://example.com/rice>', 'https://example.com/rice'],
    ['See https://en.wikipedia.org/wiki/Adobo_(dish).', 'https://en.wikipedia.org/wiki/Adobo_(dish)'],
    ['Paste "https://" here, like https://example.com/rice', 'https://example.com/rice'],
    ['Try www.example.com/rice tonight', 'https://www.example.com/rice'],
    ['Watch (vm.tiktok.com/ZT1abc/)!', 'https://vm.tiktok.com/ZT1abc/'],
  ])('reads %s', (text, link) => { expect(recipeLinkFrom(text)).toBe(link); });

  it.each(['', '   ', 'red rice', 'rice', 'ftp://example.com', 'name@example.com', '1.5 cups', 'javascript:alert(1)', 'https://', 'See https://...', 'I loved it.So good', '1/2 cup and/or more', 'name@example.com is mine'])(
    'finds no link in "%s"', text => { expect(recipeLinkFrom(text)).toBeNull(); });
});
