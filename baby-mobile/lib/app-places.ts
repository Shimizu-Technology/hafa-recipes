import type { Href } from "expo-router";
import type { Bootstrap } from "./models";
import { peopleEditable } from "./contacts";
import { familyOpen, remindersOn } from "./spaces";

/** A screen Search can open, and the everyday words someone might type for it. */
export interface AppPlace {
  title: string;
  detail: string;
  /** Where it opens; a place that's per baby gets the baby Today would show (`child`). */
  href: Href | ((child: string) => Href);
  words: readonly string[];
  /** Shown only where this account has it. */
  shown?: (bootstrap?: Bootstrap | null) => boolean;
}

/**
 * Search used to find only entries, so a grandparent typing "photos" or "doctor" got "No matches" (#909). These are the
 * places, in plain words, found by the start of any word she types.
 */
export const appPlaces: readonly AppPlace[] = [
  { title: "Help", detail: "911 and your people to call", href: "/help", words: ["help", "911", "emergency", "urgent", "call", "phone", "number", "sick", "fever"] },
  { title: "People to call", detail: "Change who’s on Help", href: "/people", words: ["people", "contacts", "doctor", "pediatrician", "number", "phone", "call"], shown: peopleEditable },
  { title: "Photos & papers", detail: "Every photo and paper, in one place", href: (child) => ({ pathname: "/photos", params: { child } }), words: ["photos", "pictures", "pics", "album", "papers", "documents", "moments", "camera"] },
  { title: "Care logs", detail: "Every feed, diaper and sleep", href: { pathname: "/care-logs", params: { filter: "care" } }, words: ["logs", "feeds", "feeding", "bottle", "breastfeed", "nursing", "diapers", "poo", "pee", "sleep", "naps", "history"] },
  { title: "Doctor summary", detail: "One page to bring to an appointment", href: "/doctor-summary", words: ["doctor", "summary", "pdf", "print", "share", "appointment", "checkup", "visit"] },
  { title: "Well visits & shots", detail: "Suggested visits, and the shots you record", href: "/well-visits", words: ["well", "visits", "checkup", "appointment", "shots", "vaccines", "immunizations"] },
  { title: "Growth", detail: "Weight, length and head size", href: "/growth", words: ["growth", "weight", "length", "height", "head", "measurements", "chart"] },
  { title: "Milestones", detail: "CDC’s list, and your keepsakes", href: "/milestones", words: ["milestones", "firsts", "smile", "rolling", "crawling", "walking"] },
  { title: "Journal", detail: "Your entries and doctor questions", href: "/journal", words: ["journal", "notes", "diary", "questions", "concerns", "worries"] },
  { title: "Family", detail: "Who’s here, and invites", href: "/family", words: ["family", "invite", "partner", "husband", "wife", "grandma", "grandpa", "caregiver", "nanny", "share"], shown: familyOpen },
  { title: "Reminders", detail: "What notifies you, and quiet hours", href: "/reminders", words: ["reminders", "notifications", "alarm", "alerts"], shown: remindersOn },
  { title: "Buttons & cards", detail: "Choose what’s on Today and Tracker", href: "/what-shows", words: ["buttons", "cards", "customize", "hide", "show", "medicine", "vitamin", "pumping"] },
  { title: "Recently Deleted", detail: "Bring back something you deleted", href: "/recently-deleted", words: ["deleted", "trash", "restore", "undo", "recover"], shown: (bootstrap) => !!bootstrap?.recently_deleted },
  { title: "Settings", detail: "Your details, babies, family and privacy", href: "/settings", words: ["settings", "account", "profile", "privacy", "sign out", "log out", "baby profile"] },
];

/**
 * The places any of whose words starts with a word she typed ("photo" finds Photos & papers), in the list's order, each with
 * where it opens. One for a baby opens on `child`, and isn't offered without one.
 */
export function placesFor(query: string, bootstrap?: Bootstrap | null, child?: string | null) {
  const typed = query.toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length >= 2);
  if (!typed.length) return [];
  return appPlaces.filter((place) => (!place.shown || place.shown(bootstrap)) && (typeof place.href !== "function" || !!child)
    && typed.some((word) => [...place.words, place.title.toLocaleLowerCase()].some((known) => known.split(/\s+/).some((part) => part.startsWith(word)))))
    .map((place) => ({ ...place, href: typeof place.href === "function" ? place.href(child!) : place.href }));
}
