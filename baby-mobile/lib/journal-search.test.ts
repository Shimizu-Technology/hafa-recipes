import { beforeEach, describe, expect, it } from "vitest";
import { clearSearches, keepSearch, pruneSearches, searchScope, typedSearch } from "./journal-search";

const ana = { id: "ana", name: "Ana", space_id: "fam", revision: 1 }, kai = { id: "kai", name: "Kai", space_id: "fam", revision: 1 };
const boot = (children = [ana, kai], access_version = 1, generation = 1) =>
  ({ generation, children, spaces: [{ id: "fam", kind: "family", role: "parent", generation: 3, access_version }] }) as never;

describe("Journal's search, kept by session and scope (#1206)", () => {
  let session: object;
  beforeEach(() => { clearSearches(); session = {}; });

  it("keeps each baby's, Everything's and no baby's apart, by account and generation", () => {
    const scopes = [searchScope("o", boot(), "ana", false), searchScope("o", boot(), "kai", false), searchScope("o", boot(), null, true),
      searchScope("o", boot(), null, false), searchScope("other", boot(), "ana", false), searchScope("o", boot(undefined, 1, 2), "ana", false)];
    expect(new Set(scopes).size).toBe(scopes.length);
    // The same baby, whether from the route or Today's choice, is the same scope.
    expect(searchScope("o", boot(), "ana", false)).toBe(searchScope("o", boot(), "ana", true));
    expect(searchScope("o", boot(), "gone", false)).toBeUndefined();
    expect(searchScope("", boot(), "ana", false)).toBeUndefined();
  });

  it("never finds text across a change of access, or after the baby was lost and rejoined at the same version", () => {
    const before = searchScope("o", boot(), "ana", false);
    keepSearch(session, before, "rash");
    expect(typedSearch(session, before)).toBe("rash");
    expect(typedSearch(session, searchScope("o", boot(undefined, 2), "ana", false))).toBe("");
    pruneSearches(session, "o", boot([kai]));
    expect(typedSearch(session, searchScope("o", boot(), "ana", false))).toBe("");
  });

  it.each(["personal", null])("drops searches for %s when family access changes before bootstrap", (id) => {
    const roster = boot([{ ...ana, id: "personal", space_id: "own" }]);
    const key = searchScope("o", roster, id, !id);
    keepSearch(session, key, "rash");
    expect(typedSearch(session, searchScope("o", roster, id, !id, { fam: 2 }))).toBe("");
    pruneSearches(session, "o", roster, { fam: 2 });
    expect(typedSearch(session, key)).toBe("");
  });

  it("keeps what's still in reach when something else changes, and nothing for another session or after sign-out", () => {
    const scope = searchScope("o", boot(), "kai", false);
    keepSearch(session, scope, "fever");
    pruneSearches(session, "o", boot([kai]));
    // Ana's leaving changes the family's access for Kai only if the space's own version moves.
    expect(typedSearch(session, scope)).toBe("fever");
    expect(typedSearch({}, scope)).toBe("");
    pruneSearches(session, "o", null);
    expect(typedSearch(session, scope)).toBe("");
    keepSearch(session, scope, "fever");
    clearSearches();
    expect(typedSearch(session, scope)).toBe("");
  });
});
