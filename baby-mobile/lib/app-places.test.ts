import { describe, expect, it, vi } from "vitest";
vi.mock("expo-router", () => ({ router: {}, useNavigationContainerRef: () => ({}) }));
import { appPlaces, placesFor } from "./app-places";
import type { Bootstrap, Child } from "./models";

const mia = { id: "mia" } as Child,
  titles = (query: string, bootstrap?: Partial<Bootstrap>, child: Child | null = mia) => placesFor(query, bootstrap as Bootstrap, child).map((place) => place.title);

describe("Search's places in the app (#909)", () => {
  it("finds a screen by the start of an everyday word, in any case", () => {
    expect(titles("photo")).toEqual(["Photos & papers"]);
    expect(titles("Pictures of Lani")).toEqual(["Photos & papers"]);
    expect(titles("911")).toEqual(["Help"]);
    expect(titles("vaccine")).toEqual(["Well visits & shots"]);
    expect(titles("weight")).toEqual(["Growth"]);
    expect(titles("sign out")).toEqual(["Settings"]);
  });

  it("opens a baby's album on that baby, and offers none without one", () => {
    expect(placesFor("photos", null, mia)[0].href).toEqual({ pathname: "/photos", params: { child: "mia" } });
    expect(titles("photos", undefined, null)).toEqual([]);
    expect(placesFor("911", null, null)[0].href).toBe("/help");
  });

  it("asks nothing of one letter or of words that name no place", () => {
    expect(titles("")).toEqual([]);
    expect(titles("p")).toEqual([]);
    expect(titles("swaddle")).toEqual([]);
  });

  it("matches a phrase or a long title only as typed, so everyday questions don't name a place by one small word", () => {
    expect(titles("baby rash")).toEqual([]);
    expect(titles("baby hiccups")).toEqual([]);
    expect(titles("how to burp")).toEqual([]);
    expect(titles("spit out")).toEqual([]);
    expect(titles("log")).toEqual(["Care logs"]);
    expect(titles("log out")).toEqual(["Care logs", "Settings"]);
    expect(titles("sign o")).toEqual(["Settings"]);
    expect(titles("design outfits")).toEqual([]);
    expect(titles("Photos & papers")).toEqual(["Photos & papers"]);
  });

  it("finds a known word with a plain ending", () => {
    expect(titles("bottles")).toEqual(["Care logs"]);
    expect(titles("sleeping")).toEqual(["Care logs"]);
    expect(titles("breastfeeding")).toEqual(["Care logs"]);
    expect(titles("checkups")).toEqual(["Doctor summary", "Well visits & shots"]);
    expect(titles("poop")).toEqual(["Care logs"]);
  });

  it("finds the First week list for a parent, opening its preview on Today's baby", () => {
    const parent = { personal_space_id: "me", spaces: [{ id: "me", kind: "personal", role: "parent" }] } as unknown as Bootstrap;
    // "first" also names Milestones' firsts.
    expect(titles("first week", parent)).toEqual(["First week list", "Milestones"]);
    expect(titles("coming home", parent)).toEqual(["First week list"]);
    expect(placesFor("first week", parent, mia)[0].href).toEqual({ pathname: "/routines", params: { start: "first-week", child: "mia" } });
    expect(titles("first week", parent, null)).not.toContain("First week list");
    const caregiver = { personal_space_id: "me", spaces: [{ id: "me", kind: "personal", role: "parent" }, { id: "fam", kind: "family", role: "caregiver" }] } as unknown as Bootstrap;
    expect(titles("first week", caregiver, { id: "mia", space_id: "fam" } as Child)).not.toContain("First week list");
  });

  it("sends vitamin and medicine to the logs, not to Buttons & cards", () => {
    expect(titles("vitamin")).toEqual(["Care logs"]);
    expect(titles("medicine")).toEqual(["Care logs"]);
  });

  it("opens Journal on all her writing, so her doctor questions are there", () => {
    const href = placesFor("questions", null, null)[0].href as { pathname: string; params: { filter: string } };
    expect(href.pathname).toBe("/journal");
    expect(href.params.filter).toBe("all");
  });

  it("offers Buttons & cards to a parent of the baby, on that baby, and never to a caregiver", () => {
    expect(placesFor("buttons", null, mia)[0].href).toEqual({ pathname: "/what-shows", params: { child: "mia" } });
    expect(titles("buttons", undefined, null)).toEqual([]);
    const helping = { spaces: [{ id: "f", kind: "family", role: "caregiver" }] } as Partial<Bootstrap>;
    expect(titles("buttons", helping, { id: "mia", space_id: "f" } as Child)).toEqual([]);
    const parent = { spaces: [{ id: "f", kind: "family", role: "parent" }] } as Partial<Bootstrap>;
    expect(titles("buttons", parent, { id: "mia", space_id: "f" } as Child)).toEqual(["Buttons & cards"]);
  });

  it("keeps birth papers parent-only and opens the right summary", () => {
    const child = { id: "second", name: "Bo", space_id: "f", birth_date: "2026-09-01" } as Child;
    const helping = { spaces: [{ id: "f", kind: "family", role: "caregiver" }] } as Partial<Bootstrap>;
    expect(titles("blood spot", helping, child)).toEqual(["Well visits & shots"]);
    expect(titles("screening", undefined, mia)).toEqual(["Well visits & shots"]);
    expect(placesFor("doctor summary", null, child)[0].href).toEqual({ pathname: "/doctor-summary", params: { child: "second" } });
    const mixed = { personal_space_id: "mine", children: [child, { ...child, id: "private", space_id: "mine" }] } as Bootstrap;
    expect(placesFor("hearing", mixed, child).map(item => item.detail)).toEqual([
      "Bo · Family · Hospital papers and newborn screening", "Bo · Family · Visits, tests and recorded shots",
    ]);
    expect(titles("prenatal")).toContain("Well visits & shots");
    expect(titles("results")).toContain("Well visits & shots");
  });

  it("shows a place only where this account has it", () => {
    expect(titles("invite")).toEqual([]);
    expect(titles("invite", { spaces: [{ id: "p", kind: "personal", role: "parent" }] } as Partial<Bootstrap>)).toEqual(["Family"]);
    expect(titles("trash")).toEqual([]);
    expect(titles("trash", { recently_deleted: { days: 30 } })).toEqual(["Recently Deleted"]);
    expect(titles("alarm")).toEqual([]);
    expect(titles("alarm", { reminders: { push: true } } as Partial<Bootstrap>)).toEqual(["Reminders"]);
  });

  it("names each place once, with words she might type", () => {
    expect(new Set(appPlaces.map((place) => place.title)).size).toBe(appPlaces.length);
    for (const place of appPlaces) expect(place.words.length, place.title).toBeGreaterThan(2);
  });

  describe("with siblings (#1206)", () => {
    const ana = { id: "ana", name: "Ana", space_id: "f", birth_date: "2026-11-01" } as Child, kai = { id: "kai", name: "Kai", space_id: "f", birth_date: "2024-03-01" } as Child,
      family = { personal_space_id: "me", spaces: [{ id: "f", kind: "family", role: "parent" }], children: [ana, kai] } as unknown as Bootstrap;
    const place = (query: string, child: Child | null, bootstrap = family) => placesFor(query, bootstrap, child)[0];

    it("opens every per-baby place on the baby Today shows, with their name on the row", () => {
      expect(place("feeds", kai)).toMatchObject({ detail: "Kai · Every feed, diaper and sleep", href: { pathname: "/care-logs", params: { filter: "care", child: "kai" } } });
      expect(place("weight", kai)).toMatchObject({ detail: "Kai · Weight, length and head size", href: { pathname: "/growth", params: { child: "kai" } } });
      expect(place("crawling", kai)).toMatchObject({ detail: "Kai · CDC’s list, and your keepsakes", href: { pathname: "/milestones", params: { child: "kai" } } });
      expect(place("photos", kai)).toMatchObject({ detail: "Kai · Every photo and paper, in one place", href: { pathname: "/photos", params: { child: "kai" } } });
      expect(place("routines", kai)).toMatchObject({ detail: "Kai · Checklists, chosen plans and reminders", href: { pathname: "/routines", params: { child: "kai" } } });
      const journal = place("diary", ana).href as { pathname: string; params: Record<string, string> };
      expect(journal.pathname).toBe("/journal");
      expect(journal.params).toMatchObject({ filter: "all", child: "ana" });
    });

    it("says a family-wide page is everyone's when there's no baby to open it on, and opens it on Everything, not Today's", () => {
      expect(place("feeds", null)).toMatchObject({ detail: "Every baby · Every feed, diaper and sleep", href: { pathname: "/care-logs", params: { filter: "care", child: "all" } } });
      expect(place("lists", null)).toMatchObject({ detail: "Every baby · Checklists, chosen plans and reminders", href: { pathname: "/routines", params: { child: "all" } } });
      expect((place("journal", null).href as { params: Record<string, string> }).params).toMatchObject({ filter: "all", child: "all" });
      // With one baby there's nobody else it could be.
      expect(place("feeds", null, { ...family, children: [ana] }).detail).toBe("Every feed, diaper and sleep");
    });

    it("tells two babies with the same name apart", () => {
      const twin = { ...ana, id: "twin", birth_date: "2026-11-02" } as Child, twins = { ...family, children: [ana, twin] } as Bootstrap;
      expect(place("feeds", twin, twins).detail).toBe("Ana · Born 2026-11-02 · Every feed, diaper and sleep");
      expect(place("summary", ana, twins).detail).toBe("Ana · Born 2026-11-01 · One page to bring to an appointment");
    });

    it("names the baby on Buttons & cards, told apart from a same-named sibling", () => {
      expect(place("buttons", kai)).toMatchObject({ detail: "Kai · Choose what’s on Today and Tracker", href: { pathname: "/what-shows", params: { child: "kai" } } });
      const twin = { ...ana, id: "twin" } as Child, twins = { ...family, children: [ana, twin] } as Bootstrap;
      expect(place("buttons", twin, twins).detail).toMatch(/^Ana · Born 2026-11-01 · Profile \d · /);
      expect(place("buttons", twin, twins).detail).not.toBe(place("buttons", ana, twins).detail);
    });

    it("offers nothing that opens on one baby when the baby it was asked for is gone", () => {
      for (const words of ["feeds", "summary", "journal", "lists", "photos", "weight", "hospital papers"])
        expect(placesFor(words, family, undefined, true).filter((one) => typeof one.href === "object" && "params" in one.href && one.href.params && "child" in one.href.params), words).toEqual([]);
      expect(placesFor("summary", family, undefined, true)).toEqual([]);
      expect(placesFor("911", family, undefined, true).map((one) => one.title)).toEqual(["Help"]);
    });

    it("keeps the birth record opened by the baby's id", () => {
      expect(placesFor("hospital papers", family, ana).find((one) => one.title === "Birth record")!.href).toEqual({ pathname: "/birth-record", params: { id: "ana" } });
    });
  });
});
