import { beforeEach, expect, it, vi } from "vitest";
import type { Bootstrap } from "./models";

const m = vi.hoisted(() => ({ alert: vi.fn(), open: vi.fn() }));
vi.mock("react-native", () => ({ Alert: { alert: m.alert }, Linking: { openURL: m.open } }));
import { spitUpCallLine, spitUpCallTitle, spitUpErLine } from "./medical-wording";
import { spitUpAlert } from "./spit-up-alert";

const family = (doctor?: object) => ({ children: [{ id: "juniper", name: "Juniper", revision: 1, details: { doctor } }, { id: "wren", name: "Wren", revision: 1, details: { doctor: { phone: "671-555-0177" } } }] }) as unknown as Bootstrap;
const office = "671-555-0142", late = "671-555-0188";
const then = vi.fn(), openHelp = vi.fn(), failed = vi.fn();
const show = (doctor?: object, call: "bile" | "blood" | "vomits" = "blood", childId: string | null = "juniper") => {
  spitUpAlert({ call, childId, bootstrap: family(doctor), then, openHelp, failed });
  const [title, message, buttons, options] = m.alert.mock.calls.at(-1)!;
  return { title, message, options, names: buttons.map((one: { text: string }) => one.text), press: (text: string) => buttons.find((one: { text: string }) => one.text === text).onPress() };
};
beforeEach(() => { vi.clearAllMocks(); m.open.mockResolvedValue(undefined); });

it("has this baby's doctor to call, the after-hours number first, and Help with no number saved", () => {
  expect(show({ name: "Dr. Marigold", phone: office }).names).toEqual([`Call ${office}`, "OK"]);
  expect(show({ name: "Dr. Marigold", phone: office, after_hours_phone: late }).names).toEqual([`Call after hours ${late}`, `Call office ${office}`, "OK"]);
  // One number in both boxes still says which is which.
  expect(show({ phone: office, after_hours_phone: office }).names).toEqual([`Call after hours ${office}`, `Call office ${office}`, "OK"]);
  for (const none of [show({ name: "Dr. Marigold" }), show(undefined), show({ phone: office }, "blood", null)]) expect(none.names).toEqual(["Open Help", "OK"]);
});
it("names the ER only for green or yellow, and can't be dismissed by a tap outside", () => {
  expect(show({ phone: office }, "bile")).toMatchObject({ title: spitUpCallTitle, message: `${spitUpErLine}\n\n${spitUpCallLine}`, options: { cancelable: false } });
  for (const call of ["blood", "vomits"] as const) expect(show({ phone: office }, call).message).toBe(spitUpCallLine);
});
it("opens the entry on every answer before the phone or Help, and says the number when this device can't call", async () => {
  show({ phone: office }).press("OK");
  expect([then.mock.calls.length, m.open.mock.calls.length]).toEqual([1, 0]);
  show(undefined).press("Open Help");
  expect([then.mock.calls.length, openHelp.mock.calls.length]).toEqual([2, 1]);
  expect(then.mock.invocationCallOrder[1]).toBeLessThan(openHelp.mock.invocationCallOrder[0]!);
  m.open.mockRejectedValue(new Error("no phone"));
  show({ phone: office }).press(`Call ${office}`);
  expect(m.open).toHaveBeenCalledWith("tel:6715550142");
  expect(then).toHaveBeenCalledTimes(3);
  expect(then.mock.invocationCallOrder[2]).toBeLessThan(m.open.mock.invocationCallOrder[0]!);
  await vi.waitFor(() => expect(failed).toHaveBeenCalledWith(`This device couldn’t do that. The number is ${office}.`));
});
