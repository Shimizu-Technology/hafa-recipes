import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import { emptyState, type BottleSize, type Child, type DeviceState } from "./models";

const m = vi.hoisted(() => ({ baby: null as any, toast: vi.fn() }));
vi.mock("react-native", () => ({ View: "View" }));
vi.mock("expo-crypto", () => ({ randomUUID: () => "id" }));
vi.mock("@/lib/context", () => ({ useBaby: () => m.baby }));
vi.mock("../components/ui", () => ({ Button: "Button", Copy: "Copy", tap: () => undefined, useToast: () => m.toast }));
vi.mock("../components/sheet", async () => {
  const { createElement } = await import("react");
  return { Sheet: ({ visible, children }: { visible: boolean; children: React.ReactNode }) => (visible ? createElement("Sheet", null, children) : null),
    SheetProblem: ({ children }: { children: React.ReactNode }) => createElement("SheetProblem", null, children) };
});
vi.mock("../components/quick-log", () => ({ AmountStepper: "AmountStepper" }));
import { UsualBottle } from "../components/usual-bottle";

const baby = (bottle?: BottleSize) => ({ id: "c", name: "Mia", birth_date: "2026-11-01", due_date: null, revision: 4, space_id: "fam", generation: 1,
  details: bottle ? { sex: "girl", bottle } : { sex: "girl" } }) as unknown as Child;
let renderer: ReactTestRenderer | undefined;
const all = (type: string) => renderer!.root.findAll((n) => String(n.type) === type);
const button = (title: string) => all("Button").find((n) => n.props.title === title);
const stepper = () => all("AmountStepper")[0];
const words = () => all("Copy").map((n) => [n.props.children].flat().join(""));
const problem = () => all("SheetProblem").map((n) => n.props.children).join("");
const held = () => m.baby.state.bootstrap.children[0] as Child;

// As the API answers: what was sent replaces what was there, and null takes it off.
const answer = (child: Child) => async (write: Partial<Child>) => ({ ...child, revision: 5,
  details: Object.fromEntries(Object.entries({ ...child.details, ...write.details }).filter(([, value]) => value !== null)) });
function setup(child: Child, reply: (write: Partial<Child>) => Promise<Partial<Child>> = answer(child)) {
  let state = { ...emptyState(), bootstrap: { generation: 1, children: [child] } } as unknown as DeviceState;
  m.baby = { get state() { return state; }, refresh: vi.fn(async () => undefined), api: { child: vi.fn(reply) },
    commit: vi.fn(async (change: (s: DeviceState) => DeviceState) => { state = change(state); }) };
}
async function render(child: Child) { await act(async () => { renderer = create(<UsualBottle child={child} />); }); }
async function press(title: string) {
  const node = button(title);
  expect(node, title).toBeDefined();
  await act(async () => { await node!.props.onPress(); });
}
async function enter(amount: number, unit: BottleSize["unit"]) { await act(async () => stepper().props.onChange({ amount, unit })); }

beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); m.toast.mockClear(); });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });

it("saves a usual bottle for the baby straight away, and says so", async () => {
  const child = baby();
  setup(child);
  await render(child);
  expect(all("View")[1].props.accessibilityLabel).toBe("Usual formula bottle: not set.");
  await press("Set usual bottle");
  await enter(120, "ml");
  await press("Save");
  expect(m.baby.api.child).toHaveBeenCalledWith({ id: "c", revision: 4, details: { bottle: { amount: 120, unit: "ml" } } }, expect.anything());
  expect(held().details?.bottle).toEqual({ amount: 120, unit: "ml" });
  expect(m.toast).toHaveBeenCalledWith("Saved. Formula bottles start at 120\u00A0mL.");
  expect(stepper()).toBeUndefined();
});

it("clears it, and the words fit a family of one or with caregivers", async () => {
  const child = baby({ amount: 2, unit: "oz" });
  setup(child);
  await render(child);
  expect(all("View")[1].props.accessibilityLabel).toBe("Usual formula bottle: 2\u00A0oz. A leftover counts down for 1 hour on Today.");
  await press("Change usual bottle");
  expect(words().join(" ")).not.toMatch(/both parents|both phones/i);
  expect(words()).toEqual(expect.arrayContaining([expect.stringContaining("everyone who cares for Mia"), expect.stringContaining("Saved for Mia.")]));
  await press("Clear usual bottle");
  expect(m.baby.api.child).toHaveBeenCalledWith({ id: "c", revision: 4, details: { bottle: null } }, expect.anything());
  expect(held().details?.bottle).toBeUndefined();
  expect(m.toast).toHaveBeenCalledWith("Cleared usual bottle size.");
});

it("someone changed the baby first: it's read again, and nothing shows as saved", async () => {
  const child = baby();
  setup(child, async () => { throw new ApiError("This baby changed; refresh before saving", 409); });
  await render(child);
  await press("Set usual bottle");
  await press("Save");
  expect(m.baby.refresh).toHaveBeenCalled();
  expect(problem()).toBe("This baby changed; refresh before saving");
  expect(held().details?.bottle).toBeUndefined();
  expect(m.toast).not.toHaveBeenCalled();
});

it("an older API that drops the setting isn't a save", async () => {
  const child = baby();
  setup(child, async () => ({ ...child, revision: 5, details: { sex: "girl" } }));
  await render(child);
  await press("Set usual bottle");
  await press("Save");
  expect(problem()).toBe("That couldn’t be saved yet. Try again after updating Håfa Baby.");
  expect(held().details?.bottle).toBeUndefined();
  expect(stepper()).toBeDefined();
});

it("stops where the API does: a litre, or 34 oz", async () => {
  const child = baby();
  setup(child);
  await render(child);
  await press("Set usual bottle");
  for (const [amount, unit, fits] of [[34, "oz", true], [34.5, "oz", false], [1000, "ml", true], [1001, "ml", false], [0, "ml", false]] as const) {
    await enter(amount, unit);
    expect(button("Save")!.props.disabled, `${amount} ${unit}`).toBe(!fits);
    expect(stepper().props.note).toBe(fits ? undefined : amount <= 0 ? "Enter a valid amount" : unit === "oz" ? "Up to 34\u00A0oz" : "Up to 1000\u00A0mL");
  }
  // One sent anyway (a stale build, say) comes back as not set rather than as a size the API wouldn't keep.
  await act(async () => renderer!.update(<UsualBottle child={baby({ amount: 40, unit: "oz" })} />));
  expect(all("View")[1].props.accessibilityLabel).toBe("Usual formula bottle: not set.");
});
