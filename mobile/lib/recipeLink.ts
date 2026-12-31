const WEB_LINK = /https?:\/\/[^\s<>"“”]+/gi;
const BARE_LINK = /^(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:[/?#]\S*)?$/i;
/** Inside a sentence, "it.So" is a missing space, not a link, so there a bare link needs a path or "www." */
const BARE_LINK_IN_TEXT = /^(?:www\.(?:[a-z0-9-]+\.)+[a-z]{2,}|(?:[a-z0-9-]+\.)+[a-z]{2,}\/[^\s/])\S*$/i;

/** Ends the link where the sentence around it takes over: at a bracket the link didn't open, or at closing punctuation. */
function trimLink(link: string): string {
  const open: string[] = [];
  let end = link.length;
  for (let i = 0; i < link.length; i += 1) {
    if ('([{'.includes(link[i])) open.push(link[i]);
    else if (')]}'.includes(link[i]) && open.pop() !== { ')': '(', ']': '[', '}': '{' }[link[i]]) { end = i; break; }
  }
  return link.slice(0, end).replace(/[.,;:!"'”’>]+$/, '');
}

const hasHost = (link: string) => /^https?:\/\/[^\s/?#.:]+[.:][^\s/?#]/i.test(link);

/**
 * The link in what someone typed or pasted, ready to import, or null when there isn't one.
 * Accepts "www.example.com/rice" without https:// and a link inside a copied message.
 */
export function recipeLinkFrom(text: string): string | null {
  const value = text.trim().replace(/^\/\/(?=[a-z0-9-]+\.)/i, 'https://');
  if (/^https?:\/\/\S+$/i.test(value) && hasHost(value) && !/[<>"“”]/.test(value)) return value;
  if (BARE_LINK.test(value)) return `https://${value}`;
  for (const match of value.match(WEB_LINK) ?? []) {
    const link = trimLink(match);
    if (hasHost(link)) return link;
  }
  const bare = value.split(/[\s<>"“”]+/).map((part) => trimLink(part.replace(/^[([{'‘]+/, ''))).find((part) => BARE_LINK_IN_TEXT.test(part));
  return bare ? `https://${bare}` : null;
}
