import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ baby: null as any, open: vi.fn(async () => undefined), push: vi.fn(), toast: vi.fn(), fontScale: 1 }));
vi.mock("react-native", () => ({ View: "View", Linking: { openURL: m.open }, useWindowDimensions: () => ({ fontScale: m.fontScale }) }));
vi.mock("expo-router", () => ({ router: { push: m.push } }));
vi.mock("@/lib/context", () => ({ useBaby: () => m.baby }));
vi.mock("../components/medical-source", () => ({ MedicalSource: "MedicalSource" }));
vi.mock("../components/ui", () => ({ Button: "Button", Copy: "Copy", useToast: () => m.toast }));
import { FeverCall } from "../components/fever-call";

let renderer: ReactTestRenderer | undefined;
const buttons = () => renderer!.root.findAll((node) => String(node.type) === "Button");
const mount = async (doctor: object) => {
  m.baby = { state: { bootstrap: { children: [{ id: "k", name: "Kai", revision: 1, details: { doctor } }] } } };
  await act(async () => { renderer = create(<FeverCall childId="k" />); });
};
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); m.open.mockClear(); m.push.mockClear(); m.fontScale = 1; });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });

describe("the fever line's call (#893)", () => {
  it("dials the baby's doctor after hours first, then the office, each said", async () => {
    await mount({ name: "Dr. Cruz", phone: "671-555-0101", after_hours_phone: "671-555-0911" });
    expect(buttons().map((one) => one.props.title)).toEqual(["Call after hours or emergency\n671-555-0911", "Call Dr. Cruz, office\n671-555-0101"]);
    await act(async () => buttons()[0].props.onPress());
    expect(m.open).toHaveBeenCalledWith("tel:6715550911");
  });
  it("has only the office with no after-hours number, as an older API sends it", async () => {
    await mount({ name: "Dr. Cruz", phone: "671-555-0101" });
    expect(buttons().map((one) => one.props.title)).toEqual(["Call Dr. Cruz\n671-555-0101"]);
  });
  it("opens Help when the baby has no number, and at the largest text puts each number under its button", async () => {
    await mount({ name: "Dr. Cruz" });
    expect(buttons().map((one) => one.props.title)).toEqual(["Open Help"]);
    await act(async () => renderer!.unmount());
    m.fontScale = 2.5;
    await mount({ phone: "671-555-0101", after_hours_phone: "671-555-0911" });
    expect(buttons().map((one) => one.props.title)).toEqual(["Call after hours or emergency", "Call the office"]);
  });
  it("at the largest text, says a nameless office number once, under a plain Call", async () => {
    m.fontScale = 2.5;
    await mount({ phone: "671-555-0101" });
    expect(buttons().map((one) => one.props.title)).toEqual(["Call"]);
    const numbers = renderer!.root.findAll((node) => String(node.type) === "Copy" && node.props.children === "671-555-0101");
    expect(numbers).toHaveLength(1);
  });
});
