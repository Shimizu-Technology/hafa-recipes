import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withDay } from "./tracker";

const os = vi.hoisted(() => ({ OS: "ios" }));
vi.mock("react-native", () => ({ Modal: "Modal", Platform: os, View: "View", useColorScheme: () => "light" }));
vi.mock("@react-native-community/datetimepicker", () => ({ default: "DateTimePicker" }));
vi.mock("@/lib/tracker", () => import("./tracker"));
vi.mock("../components/ui", () => ({ Button: "Button", Card: "Card", Copy: "Copy", useColors: () => ({}) }));
import { DateField, nudgeWorks, nudged } from "../components/date-field";

describe("a new day keeps the time she chose", () => {
  it("on the family's clock, whatever time the picker hands back", () => {
    const born = new Date("2026-12-08T13:40:00.000Z"); // 11:40 PM, Dec 8, in Guam.
    // iOS's date spinner hands back the picked day at midnight on its clock.
    expect(withDay(new Date("2026-12-05T14:00:00.000Z"), born, "Pacific/Guam").toISOString()).toBe("2026-12-06T13:40:00.000Z"); // Dec 6, 12:00 AM.
    // Or at whatever time it kept: still the day picked, at 11:40 PM.
    expect(withDay(new Date("2026-12-07T02:15:00.000Z"), born, "Pacific/Guam").toISOString()).toBe("2026-12-07T13:40:00.000Z"); // Dec 7, 12:15 PM.
  });
  it("across a clock change, as that day's clock reads it", () => {
    const evening = new Date("2026-03-07T02:30:00.000Z"); // 6:30 PM PST, Mar 6.
    expect(withDay(new Date("2026-03-09T08:00:00.000Z"), evening, "America/Los_Angeles").toISOString()).toBe("2026-03-10T01:30:00.000Z"); // 6:30 PM PDT.
  });
});

describe("DateField", () => {
  let view: ReactTestRenderer | undefined;
  const all = (type: string) => view!.root.findAll((n) => String(n.type) === type);
  const button = (title: string) => all("Button").find((n) => n.props.title === title)!;
  beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); os.OS = "ios"; });
  afterEach(async () => { await act(async () => view?.unmount()); view = undefined; vi.unstubAllGlobals(); });
  const mount = async (props: { onChange: (iso: string) => void; maximumDate?: Date; value?: string; dateOnly?: boolean; timeZone?: string }) => {
    await act(async () => { view = create(<DateField label="Day and time" value="2026-12-08T13:40:00.000Z" timeZone="Pacific/Guam" {...props} />); });
  };
  it("names its field on each button, so Started and Ended on one sheet aren't two bare times", async () => {
    await mount({ onChange: vi.fn() });
    expect(all("Button").slice(0, 2).map((n) => n.props.accessibilityLabel)).toEqual(["Day and time, date, Dec 8, 2026", "Day and time, time, 11:40 PM"]);
    await act(async () => { view = create(<DateField label="Birthday" value="2026-12-08" dateOnly onChange={vi.fn()} />); });
    expect(all("Button")[0].props.accessibilityLabel).toBe("Birthday, Dec 8, 2026");
  });
  it("changing the day on iOS keeps 11:40 PM", async () => {
    const onChange = vi.fn();
    await mount({ onChange });
    await act(async () => { all("Button")[0].props.onPress(); });
    await act(async () => { all("DateTimePicker")[0].props.onChange({ type: "set" }, new Date("2026-12-05T14:00:00.000Z")); });
    await act(async () => { button("Use this date").props.onPress(); });
    expect(onChange).toHaveBeenCalledWith("2026-12-06T13:40:00.000Z");
  });
  it("changing the day on Android keeps it too", async () => {
    os.OS = "android";
    const onChange = vi.fn();
    await mount({ onChange });
    await act(async () => { all("Button")[0].props.onPress(); });
    await act(async () => { all("DateTimePicker")[0].props.onChange({ type: "set" }, new Date("2026-12-05T14:00:00.000Z")); });
    expect(onChange).toHaveBeenCalledWith("2026-12-06T13:40:00.000Z");
  });
  it("changing the time keeps the day, and nothing passes the latest allowed", async () => {
    const onChange = vi.fn(), latest = new Date("2026-12-08T05:00:00.000Z"); // Dec 8, 3 PM in Guam.
    await mount({ onChange, maximumDate: latest, value: "2026-12-07T13:40:00.000Z" });
    await act(async () => { all("Button")[1].props.onPress(); });
    await act(async () => { all("DateTimePicker")[0].props.onChange({ type: "set" }, new Date("2026-12-07T01:05:00.000Z")); });
    await act(async () => { button("Use this time").props.onPress(); });
    expect(onChange).toHaveBeenLastCalledWith("2026-12-07T01:05:00.000Z");
    // Yesterday 11:40 PM moved to today would be later than now: it stops at now.
    await mount({ onChange, maximumDate: latest, value: "2026-12-07T13:40:00.000Z" });
    await act(async () => { all("Button")[0].props.onPress(); });
    await act(async () => { all("DateTimePicker")[0].props.onChange({ type: "set" }, new Date("2026-12-07T14:00:00.000Z")); });
    await act(async () => { button("Use this date").props.onPress(); });
    expect(onChange).toHaveBeenLastCalledWith(latest.toISOString());
  });
  it("a date-only field still gives just the day", async () => {
    const onChange = vi.fn();
    await mount({ onChange, dateOnly: true, value: "2026-12-08", timeZone: undefined });
    await act(async () => { all("Button")[0].props.onPress(); });
    await act(async () => { all("DateTimePicker")[0].props.onChange({ type: "set" }, new Date(2026, 11, 6, 15, 0)); });
    await act(async () => { button("Use this date").props.onPress(); });
    expect(onChange).toHaveBeenCalledWith("2026-12-06");
  });
});

describe("minute fixes on a log's time", () => {
  let view: ReactTestRenderer | undefined;
  const buttons = () => view!.root.findAll((n) => String(n.type) === "Button");
  const nudge = (label: string) => buttons().find((n) => n.props.accessibilityLabel === label)!;
  beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); os.OS = "ios"; });
  afterEach(async () => { await act(async () => view?.unmount()); view = undefined; vi.unstubAllGlobals(); });
  const at = "2026-12-08T13:40:00.000Z", minutes = (n: number) => new Date(Date.parse(at) + n * 60_000);

  it("moves 30, 15 or 5 minutes earlier or 5 later, so 20 minutes ago is two taps", () => {
    expect(nudged(at, -15)).toBe(minutes(-15).toISOString());
    expect(nudged(nudged(at, -15), -5)).toBe(minutes(-20).toISOString());
    expect(nudged(at, 5)).toBe(minutes(5).toISOString());
  });
  it("never moves past now or the end it must come before, nor before the start it must follow", () => {
    expect(nudged(at, 5, { latest: minutes(2) })).toBe(minutes(2).toISOString());
    expect(nudged(at, -30, { earliest: minutes(-10) })).toBe(minutes(-10).toISOString());
  });
  it("shows the four fixes on a care time, each moving the time it shows, clamped", async () => {
    const onChange = vi.fn();
    await act(async () => { view = create(<DateField label="Sleep ended" value={at} timeZone="Pacific/Guam" onChange={onChange} nudges={{ earliest: minutes(-10), latest: minutes(3) }} />); });
    expect(buttons().filter((n) => /min$/.test(n.props.title)).map((n) => n.props.title)).toEqual(["−30 min", "−15 min", "−5 min", "+5 min"]);
    await act(async () => { nudge("15 minutes earlier").props.onPress(); });
    expect(onChange).toHaveBeenLastCalledWith(minutes(-10).toISOString());
    await act(async () => { nudge("5 minutes earlier").props.onPress(); });
    expect(onChange).toHaveBeenLastCalledWith(minutes(-5).toISOString());
    await act(async () => { nudge("5 minutes later").props.onPress(); });
    expect(onChange).toHaveBeenLastCalledWith(minutes(3).toISOString());
  });
  it("shows none on a date, or where nobody asked for them", async () => {
    await act(async () => { view = create(<DateField label="When" value={at} onChange={vi.fn()} />); });
    expect(nudge("5 minutes earlier")).toBeUndefined();
    await act(async () => { view!.update(<DateField label="Day" dateOnly value="2026-12-08" onChange={vi.fn()} nudges={{}} />); });
    expect(nudge("5 minutes earlier")).toBeUndefined();
  });
  it("keeps their place, off, while there's no time yet, only where asked to", async () => {
    const onChange = vi.fn(), started = (keepsSteps: boolean) => <DateField label="Started" initialValue={at} onChange={onChange} nudges={{ latest: minutes(0) }} keepsSteps={keepsSteps} />;
    await act(async () => { view = create(started(true)); });
    const fixes = buttons().filter((n) => /min$/.test(n.props.title));
    expect(fixes.map((n) => n.props.disabled)).toEqual([true, true, true, true]);
    await act(async () => { fixes.forEach((n) => n.props.onPress()); });
    expect(onChange).not.toHaveBeenCalled();
    await act(async () => { view!.update(started(false)); });
    expect(nudge("5 minutes earlier")).toBeUndefined();
  });
});

describe("exact minute fixes", () => {
  const at = "2026-12-08T13:40:00.000Z", start = new Date(Date.parse(at) - 69_000);
  it("are offered only where they move the time by exactly what they say", () => {
    const bounds = { earliest: start, latest: new Date(at), exact: true };
    // 69 seconds into a timer, ending now: every fix would stop short at the start or at now.
    for (const minutes of [-30, -15, -5, 5]) expect(nudgeWorks(at, minutes, bounds), String(minutes)).toBe(false);
    expect(nudgeWorks(at, -5, { earliest: new Date(Date.parse(at) - 20 * 60_000), latest: new Date(at), exact: true })).toBe(true);
    expect(nudgeWorks(at, -30, { earliest: new Date(Date.parse(at) - 20 * 60_000), latest: new Date(at), exact: true })).toBe(false);
    // Without `exact`, a fix still stops at the bound, as Edit's do.
    expect(nudgeWorks(at, -30, { earliest: start, latest: new Date(at) })).toBe(true);
  });
});

describe("minute fixes on a time that's already wrong", () => {
  it("bring a time ahead of now back to now, never further ahead, even when its start is ahead too", () => {
    const now = new Date("2026-12-08T13:40:00.000Z"), ahead = new Date(now.getTime() + 10 * 60_000);
    expect(nudged(new Date(now.getTime() + 20 * 60_000).toISOString(), -5, { earliest: ahead, latest: now })).toBe(now.toISOString());
  });
  it("aren't offered when they can't move the time, or would leave it before what it follows", () => {
    const at = "2026-12-08T13:40:00.000Z", now = new Date(at), before = new Date(Date.parse(at) - 3 * 60_000);
    expect(nudgeWorks(at, 5, { latest: now })).toBe(false);
    expect(nudgeWorks(at, -5, { earliest: new Date(at) })).toBe(false);
    expect(nudgeWorks(at, -5, { earliest: before })).toBe(true);
    expect(nudgeWorks(at, -5, { earliest: new Date(Date.parse(at) + 60_000), latest: now })).toBe(false);
  });
});
