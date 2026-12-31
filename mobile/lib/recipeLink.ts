const WEB_LINK = /https?:\/\/\S+/i;
const BARE_LINK = /^(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:[/?#]\S*)?$/i;

/**
 * The link in what someone typed or pasted, ready to import, or null when there isn't one.
 * Accepts "www.example.com/rice" without https:// and a link inside a copied message.
 */
export function recipeLinkFrom(text: string): string | null {
  const value = text.trim();
  if (/^https?:\/\/\S+$/i.test(value)) return value;
  const inside = value.match(WEB_LINK)?.[0].replace(/[.,;:!"'”’]+$/, '');
  if (inside) return inside;
  return BARE_LINK.test(value) ? `https://${value}` : null;
}
