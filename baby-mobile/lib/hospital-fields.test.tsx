import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";
vi.mock("react-native", () => ({ View: "View", useWindowDimensions: () => ({ fontScale: 1 }) }));
vi.mock("../components/date-field", () => ({ DateField: "DateField" }));
vi.mock("../components/ui", () => ({ Button: "Button", Chips: "Chips", Choice: "Choice", Copy: "Copy", Field: "Field" }));
import { HospitalFields } from "../components/hospital-fields";
import { hospitalForm } from "./birth";

const draw = (props: Partial<React.ComponentProps<typeof HospitalFields>> = {}) => {
  let drawn!: ReactTestRenderer;
  act(() => { drawn = create(<HospitalFields form={hospitalForm({ hep_b: true }, "imperial")} unit="imperial" onChange={() => undefined} {...props} />); });
  return drawn.root;
};
const rows = (root: ReturnType<typeof draw>) => (root.children[0] as typeof root).children.map((node) => typeof node === "string" ? node : String(node.type));

describe("HospitalFields (D4)", () => {
  it("draws on the birth screen exactly as before: the Hep B tick, and nothing under the weight", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const root = draw();
    expect(rows(root)).toEqual(["Field", "View", "View", "View", "View", "View", "View", "DateField", "Field"]);
    expect(root.findAllByType("Choice" as never).map((node) => [node.props.label, node.props.selected])).toEqual([["Newborn screening", false], ["Vitamin K", false], ["Hep B shot", true]]);
  });
  it("on the Birth record, takes the Hep B row in the tick's place and the weight's line under the weight", () => {
    const root = draw({ hepBRow: React.createElement("Copy-row"), weightNote: React.createElement("Weight-note") });
    expect(rows(root)).toEqual(["Field", "View", "View", "View", "View", "View", "View", "Weight-note", "DateField", "Field"]);
    expect(root.findAllByType("Choice" as never).map((node) => node.props.label)).toEqual(["Newborn screening", "Vitamin K"]);
    expect(root.findAllByType("Copy-row" as never)).toHaveLength(1);
  });
});
