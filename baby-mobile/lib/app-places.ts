import type { Href } from "expo-router";
import type { Bootstrap, Child } from "./models";
import { peopleEditable } from "./contacts";
import { babyLabel, canChangeBaby, familyOpen, remindersOn } from "./spaces";
import { careLogs, journalHome } from "./use-open-journal";

/** A screen Search can open, and the everyday words someone might type for it. */
export interface AppPlace {
  title: string;
  detail: string;
  /** Where it opens, as Today and Tracker open it; one that's per baby gets the baby Today shows (`child`), and is shown only with one. */
  href: Href | ((child: Child) => Href);
  /** Single words, matched by their start or a plain ending ("bottles"); a phrase only as typed ("sign out"). */
  words: readonly string[];
  /** Shown only where this account has it, and for this baby where it's per baby. */
  shown?: (bootstrap: Bootstrap | null | undefined, child: Child | null | undefined) => boolean;
}

/**
 * Search used to find only entries, so a grandparent typing "photos" or "doctor" got "No matches" (#909). These are the
 * places, in plain words.
 */
export const appPlaces: readonly AppPlace[] = [
  { title: "Help", detail: "911 and your people to call", href: "/help", words: ["help", "911", "emergency", "urgent", "call", "phone", "number", "sick", "fever"] },
  { title: "People to call", detail: "Change who’s on Help", href: "/people", words: ["people", "contacts", "doctor", "pediatrician", "number", "phone", "call"], shown: peopleEditable },
  { title: "Photos & papers", detail: "Every photo and paper, in one place", href: (child) => ({ pathname: "/photos", params: { child: child.id } }), words: ["photos", "pictures", "pics", "album", "papers", "documents", "moments", "camera"],
    shown: (_, child) => !!child },
  { title: "Care logs", detail: "Every feed, diaper and sleep", href: careLogs, words: ["care", "logs", "feeds", "feeding", "bottle", "breastfeed", "nursing", "diapers", "poo", "poop", "pee", "sleep", "naps", "medicine", "vitamin", "pumping", "history"] },
  { title: "Doctor summary", detail: "One page to bring to an appointment", href: "/doctor-summary", words: ["doctor", "summary", "pdf", "print", "share", "appointment", "checkup", "visit"] },
  { title: "Birth record", detail: "Hospital papers and newborn screening", href: child => ({ pathname: "/birth-record", params: { id: child.id } }),
    words: ["hospital papers", "birth record", "newborn screening", "blood spot", "hearing", "screening", "heel prick"],
    shown: (bootstrap, child) => !!child?.birth_date && canChangeBaby(bootstrap, child) },
  { title: "Well visits & shots", detail: "Visits, tests and recorded shots", href: "/well-visits",
    words: ["well", "visits", "checkup", "appointment", "shots", "vaccines", "immunizations", "immunisations", "dentist", "dental", "screening", "hearing", "blood spot", "test", "results", "prenatal", "pediatrician"] },
  { title: "Growth", detail: "Weight, length and head size", href: "/growth", words: ["growth", "weight", "length", "height", "head", "measurements", "chart"] },
  // A parent's to start for the baby Today shows; the list itself is in Lists & routines for everyone it's shared with.
  { title: "First week list", detail: "A starter list for coming home", href: (child) => ({ pathname: "/routines", params: { start: "first-week", child: child.id } }),
    words: ["first week", "coming home", "discharge papers", "checklist", "visitors"], shown: (bootstrap, child) => !!child && canChangeBaby(bootstrap, child) },
  { title: "Milestones", detail: "CDC’s list, and your keepsakes", href: "/milestones", words: ["milestones", "firsts", "smile", "rolling", "crawling", "walking"] },
  // As Today opens it, on all her writing, so her doctor questions are there too.
  { title: "Journal", detail: "Your entries and doctor questions", href: journalHome, words: ["journal", "notes", "diary", "questions", "concerns", "worries"] },
  { title: "Family", detail: "Who’s here, and invites", href: "/family", words: ["family", "invite", "partner", "husband", "wife", "grandma", "grandpa", "caregiver", "nanny", "share"], shown: familyOpen },
  { title: "Reminders", detail: "What notifies you, and quiet hours", href: "/reminders", words: ["reminders", "notifications", "alarm", "alerts"], shown: remindersOn },
  // A parent's, as on Today and Tracker: a caregiver would only be told a parent chooses.
  { title: "Buttons & cards", detail: "Choose what’s on Today and Tracker", href: (child) => ({ pathname: "/what-shows", params: { child: child.id } }), words: ["buttons", "cards", "customize", "hide", "show"],
    shown: (bootstrap, child) => !!child && canChangeBaby(bootstrap, child) },
  { title: "Recently Deleted", detail: "Bring back something you deleted", href: "/recently-deleted", words: ["deleted", "trash", "restore", "undo", "recover"], shown: (bootstrap) => !!bootstrap?.recently_deleted },
  { title: "Settings", detail: "Your details, babies, family and privacy", href: "/settings", words: ["settings", "account", "profile", "privacy", "sign out", "log out"] },
];

/** Lower case, letters and numbers only, one space between words. */
const plain = (text: string) => text.toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(" ");

/** "bottles", "sleeping", "checkups": a known word with a plain ending still names its place. */
const endings = ["s", "es", "ing", "ed"];

/**
 * The places she named, in the list's order, each with where it opens. A typed word of three letters or more names a place
 * when one of its words starts with it or is it with a plain ending. A phrase, or a title of several words, needs what she
 * typed as a whole, so "baby rash" or "how to burp" names nothing. One for a baby opens on `child`.
 */
export function placesFor(query: string, bootstrap?: Bootstrap | null, child?: Child | null) {
  const typed = plain(query), words = typed.split(" ").filter((word) => word.length >= 3);
  if (!words.length) return [];
  // Whole words only, so "design outfits" doesn't hold "sign out"; "sign o" is still on its way to it.
  const names = (known: string) => known.includes(" ")
    ? ` ${typed} `.includes(` ${known} `) || (typed.includes(" ") && known.startsWith(typed))
    : words.some((word) => known.startsWith(word) || endings.some((end) => word === known + end));
  return appPlaces.filter((place) => (!place.shown || place.shown(bootstrap, child))
    && [...place.words, place.title].map(plain).some(names))
    .map((place) => {
      const href = typeof place.href === "function" ? place.href(child!) : place.href;
      if (child && (href === "/well-visits" || href === "/doctor-summary" ||
          (typeof href === "object" && href.pathname === "/birth-record"))) {
        const detail = `${babyLabel(child, bootstrap)} · ${place.detail}`;
        return { ...place, detail, href: typeof href === "object" ? href : { pathname: href, params: { child: child.id } } as Href };
      }
      return { ...place, href };
    });
}
