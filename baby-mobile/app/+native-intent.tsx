import { holdJoinLink, joinLink } from "../lib/join-link";

const widgetScreens = new Set(["contractions", "kicks"]);

/** The host of a widget's bare link, `hafababy://kicks` or with one trailing slash: no path, query, fragment, port, user
 * or `//` shorthand. Null for anything else. */
export function widgetLink(path: string) {
  return /^hafababy:\/\/([a-z]+)\/?$/.exec(path)?.[1] ?? null;
}

/** OAuth and share receipt links are consumed by their native bridges. Keeping
 * them on the index route avoids an unmatched screen during foreground intake. */
export function redirectSystemPath({ path }: { path: string; initial: boolean }) {
  const code = joinLink(path);
  if (code !== null) {
    holdJoinLink(code);
    return "/join";
  }
  if (path.length > 8192 || /[\u0000-\u001f\u007f\\]/.test(path)) return "/";
  try {
    decodeURIComponent(path);
    const url = new URL(path, "hafababy://app");
    if (url.hostname === "oauth-callback" || url.hostname.startsWith("dataUrl=")) return "/";
    // The expecting widget's buttons (#938): straight to the contraction timer or the kick counter, and nothing else.
    const bare = widgetLink(path);
    if (bare && widgetScreens.has(bare)) return `/${bare}`;
    // The feeding widget's Bottle: Add, with its Bottle panel open, since a bottle needs an amount. `link` is new each
    // time, so a second tap opens the panel again on an Add that's already open.
    if (bare === "bottle") return `/add?open=bottle&link=${Date.now()}`;
    if (path.startsWith("/") && !path.includes("%") && !path.startsWith("//")) return path;
    if (url.protocol === "hafababy:") return "/";
    return path;
  } catch {
    return "/";
  }
}
