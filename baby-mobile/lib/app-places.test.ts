import { describe, expect, it } from "vitest";
import { appPlaces, placesFor } from "./app-places";
import type { Bootstrap } from "./models";

const titles = (query: string, bootstrap?: Partial<Bootstrap>, child: string | null = "mia") => placesFor(query, bootstrap as Bootstrap, child).map((place) => place.title);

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
    expect(placesFor("photos", null, "mia")[0].href).toEqual({ pathname: "/photos", params: { child: "mia" } });
    expect(titles("photos", undefined, null)).toEqual([]);
    expect(placesFor("911", null, null)[0].href).toBe("/help");
  });

  it("asks nothing of one letter or of words that name no place", () => {
    expect(titles("")).toEqual([]);
    expect(titles("p")).toEqual([]);
    expect(titles("swaddle")).toEqual([]);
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
});
