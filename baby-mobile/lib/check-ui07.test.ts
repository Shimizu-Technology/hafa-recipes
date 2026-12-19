import { describe, expect, it } from "vitest";
import { allowed, problems, scan, stale } from "../scripts/check-ui07.mjs";

type Files = { path: string; text: string }[];
const check = (files: Files, allow?: typeof allowed) => problems(files, allow) as string[];

describe("the UI-07 guard", () => {
  it("passes on the app as it is, with every allowance used exactly", () => {
    expect(check(scan())).toEqual([]);
    expect(stale(scan())).toEqual([]);
  });

  it("fails on a new scroll anywhere, and on one more in a file that's allowed some", () => {
    expect(check([{ path: "app/new.tsx", text: "useEffect(() => { scroller.current?.scrollTo({ y: 0 }); }, [error]);" }])).toEqual([
      expect.stringContaining("app/new.tsx: 1 scroll where 0 are allowed")]);
    expect(check([{ path: "components/list.tsx", text: "onContentSizeChange={() => list.current?.scrollToEnd()}" }])).toHaveLength(1);
    // An optional call is still a call.
    expect(check([{ path: "app/new.tsx", text: "ref.current?.scrollTo?.({ y: 0 }); list.current?.scrollToEnd?.();" }])).toEqual([
      expect.stringContaining("app/new.tsx: 2 scroll where 0 are allowed")]);
    expect(check([{ path: "app/child.tsx", text: "a.scrollToEnd(); b.scrollTo({ y: 0 }); c.scrollTo({ y: 1 });" }], allowed)).toEqual([
      expect.stringContaining("app/child.tsx: 3 scroll where 2 are allowed")]);
  });

  it("fails on a field in a component that focuses itself, but not on one passing the prop on", () => {
    expect(check([{ path: "components/panel.tsx", text: "<Field label=\"Dose\" autoFocus value={dose} />" }])).toHaveLength(1);
    expect(check([{ path: "components/panel.tsx", text: "<Field label=\"Dose\" autoFocus={!recent.length} />" }])).toHaveLength(1);
    expect(check([{ path: "components/field.tsx", text: "function F({ autoFocus, onChange }: { autoFocus?: boolean }) { return <Input autoFocus={autoFocus} focus={x.autoFocus} />; }" }])).toEqual([]);
    // Right before a spread is still a bare attribute (#1009).
    expect(check([{ path: "components/panel.tsx", text: "<Field label=\"Dose\" autoFocus {...rest} />" }])).toHaveLength(1);
    // A route of its own may focus its field, but a tab is a page she was already on.
    expect(check([{ path: "app/rename.tsx", text: "<Field label=\"Name\" autoFocus />" }])).toEqual([]);
    expect(check([{ path: "app/(tabs)/library/index.tsx", text: "<Field label=\"Find\" autoFocus />" }])).toEqual([
      expect.stringContaining("app/(tabs)/library/index.tsx: 1 autoFocus")]);
  });

  it("fails on LayoutAnimation anywhere", () => {
    expect(check([{ path: "lib/list.ts", text: "LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);" }])).toEqual([
      expect.stringContaining("lib/list.ts: 2 layoutAnimation")]);
  });

  it("doesn't count what a comment says", () => {
    expect(check([{ path: "app/a.tsx", text: "// Never scroller.scrollTo( here.\n/* or autoFocus, or LayoutAnimation */\nconst url = \"https://example.com/x.scrollTo(\";" }])).toEqual([
      expect.stringContaining("1 scroll")]);
  });

  it("asks for an allowance to go when its file has gone, so a new file by that name can't inherit its room (#1009)", () => {
    const files = Object.values(allowed).flatMap((list) => Object.keys(list)).map((path) => ({ path, text: "" }));
    expect(stale(files)).toEqual([]);
    expect(stale(files.filter(({ path }) => path !== "app/child.tsx"))).toEqual([
      "app/child.tsx: allowed scroll for a file that isn't there. Take it off the allowed list."]);
  });

  it("asks for an allowance to come down when a use goes, so the room left can't hide a new one", () => {
    expect(check([{ path: "components/stat-bars.tsx", text: "<ScrollView horizontal />" }], allowed)).toEqual([
      expect.stringContaining("components/stat-bars.tsx: 0 scroll now, 1 allowed")]);
  });
});
