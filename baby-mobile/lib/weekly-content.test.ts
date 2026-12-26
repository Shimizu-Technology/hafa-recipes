import { afterEach, describe, expect, it, vi } from "vitest";
import { batches, canPreview, factSources, sourceName, weekContent, weekHasDraft, type ContentBatch } from "./weekly-content";

const approved = (batch: ContentBatch): ContentBatch => ({ ...batch, approved: true });
afterEach(() => vi.unstubAllGlobals());

describe("every batch that ships", () => {
  const facts = batches.flatMap((batch) => batch.weeks.flatMap((week) => week.facts.map((fact) => ({ batch: batch.batch, week: week.week, fact }))));
  it("has no fact without a source, and every source is a real https link", () => {
    expect(facts.length).toBeGreaterThan(0);
    for (const { batch, week, fact } of facts) {
      expect(fact.text.trim(), `${batch} week ${week}`).not.toBe("");
      expect(fact.source_url, `${batch} week ${week}: ${fact.text}`).toMatch(/^https:\/\/[^\s]+\.[^\s]+/);
      for (const url of factSources(fact)) expect(url).toMatch(/^https:\/\//);
    }
  });
  it("names where its sizes come from, and each week has a size and three short facts", () => {
    for (const batch of batches) {
      expect(batch.size_source.urls.length).toBeGreaterThan(0);
      for (const url of batch.size_source.urls) expect(url).toMatch(/^https:\/\//);
      for (const week of batch.weeks) {
        expect(week.facts.length).toBeGreaterThan(0);
        expect(week.facts.length).toBeLessThanOrEqual(3);
        expect(week.size_comparison.object.trim()).not.toBe("");
        if (week.average) expect(week.average.weight.display).toMatch(/^about (\d+ lb )?\d+ oz/);
        if (week.average?.length) expect(week.average.length.display).toMatch(/^about [\d.]+ in/);
        // Below WHO's first week there's no published number to show, and from it on there always is one.
        expect(!!week.average, `week ${week.week}`).toBe(week.week >= 14 && week.week <= 40);
        for (const fact of week.facts) expect(fact.text.length).toBeLessThanOrEqual(170);
      }
    }
  });
  it("says nothing specific to a baby's sex, since no sex is known", () => {
    for (const { fact } of facts) expect(fact.text).not.toMatch(/\b(boys?|girls?|males?|females?|sons?|daughters?)\b/i);
  });
  it("has one batch per week, so a week can never show two sets of facts", () => {
    const weeks = batches.flatMap((batch) => batch.weeks.map((week) => week.week));
    expect(new Set(weeks).size).toBe(weeks.length);
  });
});

describe("private-family review gates", () => {
  it("releases the two reviewed pregnancy batches", () => {
    for (const batch of batches) expect(batch.approved).toBe(true);
    for (let week = 4; week <= 42; week++) expect(weekContent(week)?.content.week).toBe(week);
  });
  it("holds unapproved content, and dev preview cannot bypass a release build", () => {
    const from = batches.map((batch) => ({ ...batch, approved: false }));
    vi.stubGlobal("__DEV__", false);
    expect(canPreview()).toBe(false);
    expect(weekContent(35, { from })).toBeNull();
    expect(weekContent(35, { from, preview: true })).toBeNull();
    vi.stubGlobal("__DEV__", true);
    expect(weekContent(35, { from })).toBeNull();
    expect(weekContent(35, { from, preview: true })?.content.week).toBe(35);
  });
  it("does not bundle the cut timing, reassurance or mixed newborn length claims", () => {
    const text = JSON.stringify(batches);
    expect(text).not.toContain("an ultrasound might pick it up");
    expect(text).not.toContain("several cups a day");
    expect(text).not.toContain("uncomplicated labor and healthy babies");
    expect(text).not.toMatch(/intergrowth|hadlock|figures_read|review_note/i);
    for (const batch of batches) for (const week of batch.weeks) expect(week.average?.length).toBeUndefined();
    expect(weekContent(41)?.content.average).toBeUndefined();
    expect(weekContent(42)?.content.average).toBeUndefined();
  });
  it("displays only the independently checked WHO Table 11 median weights at weeks 14–40", () => {
    // WHO fetal growth study (2017), Table 11; source rechecked 2026-11-07.
    const grams = [90, 114, 144, 179, 222, 272, 330, 398, 476, 565, 665, 778, 902, 1039, 1189, 1350, 1523, 1707, 1901, 2103, 2312, 2527, 2745, 2966, 3186, 3403, 3617];
    for (const [index, value] of grams.entries()) {
      const totalOz = Math.round(value / 28.349523125), lb = Math.floor(totalOz / 16), oz = totalOz % 16,
        metric = value < 1000 ? `${value} g` : `${(value / 1000).toFixed(1)} kg`;
      expect(weekContent(index + 14)?.content.average?.weight).toEqual({
        lb, oz, display: `about ${lb ? `${lb} lb ` : ""}${oz} oz (${metric})`,
      });
    }
  });
});

it("knows which weeks a preview has anything for, and names a link's site", () => {
  expect(weekHasDraft(34)).toBe(true);
  expect(weekHasDraft(4)).toBe(true);
  expect(weekHasDraft(3)).toBe(false);
  expect(weekHasDraft(43)).toBe(false);
  expect(sourceName("https://www.cdc.gov/hearher/maternal-warning-signs/index.html")).toBe("cdc.gov");
  expect(sourceName("https://my.clevelandclinic.org/health/articles/7247")).toBe("clevelandclinic.org");
});
