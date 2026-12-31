const WEB_LINK = /https?:\/\/[^\s<>"“”]+/gi;
const BARE_LINK = /^(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:[/?#]\S*)?$/i;
/** Inside a sentence, "it.So" is a missing space, not a link, so there a bare link needs a path or "www." */
const BARE_LINK_IN_TEXT = /^(?:www\.(?:[a-z0-9-]+\.)+[a-z]{2,}|(?:[a-z0-9-]+\.)+[a-z]{2,}\/[^\s/])\S*$/i;

/** Drops the punctuation around a link in a sentence, but keeps a bracket the link itself opened. */
function trimLink(link: string): string {
  let value = link;
  for (;;) {
    const last = value.slice(-1);
    const opener = { ')': '(', ']': '[', '}': '{' }[last];
    const closes = opener && value.split(last).length > value.split(opener).length;
    if (!closes && !/[.,;:!"'”’>]/.test(last)) return value;
    value = value.slice(0, -1);
  }
}

const hasHost = (link: string) => /^https?:\/\/[^\s/?#.:]+[.:][^\s/?#]/i.test(link);

/**
 * The link in what someone typed or pasted, ready to import, or null when there isn't one.
 * Accepts "www.example.com/rice" without https:// and a link inside a copied message.
 */
export function recipeLinkFrom(text: string): string | null {
  const value = text.trim();
  if (/^https?:\/\/\S+$/i.test(value) && hasHost(value) && !/[<>"“”]/.test(value)) return value;
  for (const match of value.match(WEB_LINK) ?? []) {
    const link = trimLink(match);
    if (hasHost(link)) return link;
  }
  if (BARE_LINK.test(value)) return `https://${value}`;
  const bare = value.split(/[\s<>"“”]+/).map((part) => trimLink(part.replace(/^[([{'‘]+/, ''))).find((part) => BARE_LINK_IN_TEXT.test(part));
  return bare ? `https://${bare}` : null;
}
