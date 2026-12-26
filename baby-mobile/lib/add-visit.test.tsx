import React from "react";
import { act, create } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ logCare: vi.fn(), toast: vi.fn(), records: [] as unknown[] }));
vi.mock("@/lib/context", () => ({ useBaby: () => ({ state: { bootstrap: { profile: { timezone: "Pacific/Guam" } } }, latest: () => ({ records: m.records, outbox: [] }) }) }));
vi.mock("@/lib/outbox", () => import("./outbox"));
vi.mock("@/lib/quick-care", () => ({ careWrite: (kind: string, child_id: string, data: unknown, occurred_at: Date) => ({ kind, child_id, data, occurred_at }), logCare: m.logCare }));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/tracker", () => import("./tracker"));
vi.mock("@/lib/well-visits", () => import("./well-visits"));
vi.mock("@/components/ui", () => ({ tap: vi.fn(), useToast: () => m.toast }));
import { useAddVisit } from "../components/add-visit";

let add!: ReturnType<typeof useAddVisit>;
function Probe() { add = useAddVisit(); return null; }
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); m.logCare.mockReset(); m.toast.mockReset(); m.records = []; });
afterEach(() => vi.unstubAllGlobals());

it("adds one appointment for two quick taps, and lets a later tap try again", async () => {
  let finish!: () => void;
  m.logCare.mockImplementation(() => new Promise((resolve) => { finish = () => resolve(async () => undefined); }));
  await act(async () => { create(<Probe />); });
  let first!: Promise<unknown>;
  await act(async () => { first = add({ title: "1-month well visit" }, "juniper", "2027-01-04"); void add({ title: "1-month well visit" }, "juniper", "2027-01-04"); });
  expect(m.logCare).toHaveBeenCalledTimes(1);
  await act(async () => { finish(); await first; });
  expect(m.toast).toHaveBeenCalledWith("Added to your calendar.", expect.anything());
  // A failed save frees the button too.
  m.logCare.mockRejectedValueOnce(new Error("This phone is full."));
  await act(async () => { await add({ title: "2-month well visit" }, "juniper", "2027-02-04"); });
  m.logCare.mockResolvedValueOnce(async () => undefined);
  await act(async () => { await add({ title: "2-month well visit" }, "juniper", "2027-02-04"); });
  expect(m.logCare).toHaveBeenCalledTimes(3);
});

it("adds nothing for a tap that lands after the save but before the button leaves the screen", async () => {
  m.logCare.mockImplementation(async (_b, write) => { m.records = [{ ...write, id: "v1", occurred_at: write.occurred_at.toISOString() }]; return async () => undefined; });
  await act(async () => { create(<Probe />); });
  // No render between the two: the screen still offers the button.
  await act(async () => { await add({ title: "1-month well visit" }, "juniper", "2027-01-04"); await add({ title: "1-month well visit" }, "juniper", "2027-01-04"); });
  expect(m.logCare).toHaveBeenCalledTimes(1);
  // The other baby's is still its own.
  await act(async () => { await add({ title: "1-month well visit" }, "kai", "2027-01-04"); });
  expect(m.logCare).toHaveBeenCalledTimes(2);
});
