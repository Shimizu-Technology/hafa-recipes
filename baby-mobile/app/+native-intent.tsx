import { holdJoinLink, joinLink } from "../lib/join-link";

const widgetScreens = new Set(["contractions", "kicks"]);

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
    const bare = url.protocol === "hafababy:" && (url.pathname === "" || url.pathname === "/") && !url.search;
    if (bare && widgetScreens.has(url.hostname)) return `/${url.hostname}`;
    // The feeding widget's Bottle: Add, with its Bottle panel open, since a bottle needs an amount.
    if (bare && url.hostname === "bottle") return "/add?open=bottle";
    if (path.startsWith("/") && !path.includes("%") && !path.startsWith("//")) return path;
    if (url.protocol === "hafababy:") return "/";
    return path;
  } catch {
    return "/";
  }
}
