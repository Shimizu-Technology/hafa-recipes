import Foundation

func item(
  _ id: String,
  checked: Bool = false,
  recipe: String? = nil,
  recipeID: String? = nil,
  quantity: String? = nil,
  unit: String? = nil,
  updatedAt: String = "2026-11-17T00:00:00Z"
) -> HafaWidgetItem {
  HafaWidgetItem(
    id: id,
    name: id,
    quantity: quantity,
    unit: unit,
    notes: nil,
    checked: checked,
    recipeID: recipeID ?? recipe.map { "id-\($0)" },
    recipeTitle: recipe,
    addedByName: nil,
    createdAt: "2026-11-01T00:00:00Z",
    updatedAt: updatedAt
  )
}

func describe(_ layout: HafaWidgetListLayout) -> [String] {
  layout.rows.map { row in
    switch row {
    case let .header(header):
      guard header.isCollapsible else { return "# \(header.title)" }
      return "\(header.isCollapsed ? ">" : "v") \(header.title) (\(header.remaining))"
    case let .item(item): return item.checked ? "x \(item.id)" : "o \(item.id)"
    }
  }
}

func expect(_ actual: [String], _ expected: [String], _ name: String) {
  precondition(actual == expected, "\(name): expected \(expected), got \(actual)")
}

let large = HafaWidgetRowMetrics(item: 30, header: 24, overflow: 24)
let medium = HafaWidgetRowMetrics(item: 25, header: 24, overflow: nil)

// Leon's list from 2026-11-17: a finished recipe and a mostly finished one.
// What is left comes first; the finished recipe gets no header and done items
// only fill leftover space under "Checked", newest first.
let leonsList = [
  item("Tony's seasoning", recipe: "Lasagna My Way", quantity: "1", unit: "tsp"),
  item("cumin", recipe: "Lasagna My Way"),
  item("onion"),
  item("Eggplant", checked: true, recipe: "Ground Beef Tinaktak", updatedAt: "2026-11-16T00:00:00Z"),
  item("mozzarella", checked: true, recipe: "Lasagna My Way", updatedAt: "2026-11-17T01:00:00Z"),
  item("garlic powder", checked: true, recipe: "Lasagna My Way", updatedAt: "2026-11-15T00:00:00Z"),
]
expect(
  describe(.make(items: leonsList, availableHeight: 300, metrics: large, showsHeaders: true)),
  ["v Added by hand (1)", "o onion", "v Lasagna My Way (2)", "o Tony's seasoning", "o cumin",
   "# Checked", "x mozzarella", "x Eggplant", "x garlic powder"],
  "unchecked first, grouped like the app, checked newest first"
)

// A recipe without a name still gets its own group, a blank name alone counts as
// added by hand, and two recipes with the same name stay apart.
expect(
  describe(.make(items: [
    item("rice", recipe: "Red Rice", recipeID: "b"),
    item("salt", recipeID: "c"),
    item("achiote", recipe: "Red Rice", recipeID: "a"),
    item("towels", recipe: " ", recipeID: " "),
  ], availableHeight: 300, metrics: large, showsHeaders: true)),
  ["v Added by hand (1)", "o towels", "v Recipe items (1)", "o salt",
   "v Red Rice (1)", "o achiote", "v Red Rice (1)", "o rice"],
  "missing, blank and repeated recipe names group like the app"
)

// A pending widget tap counts as the newest check even before the server
// returns a new updated_at.
expect(
  describe(.make(items: leonsList, pendingItemIDs: ["garlic powder"], availableHeight: 300, metrics: large, showsHeaders: true)).suffix(3).map { $0 },
  ["x garlic powder", "x mozzarella", "x Eggplant"],
  "pending checks lead the checked rows"
)

// Medium has no headers and stops when the space runs out.
let mediumLayout = HafaWidgetListLayout.make(items: leonsList, availableHeight: 100, metrics: medium, showsHeaders: false)
expect(describe(mediumLayout), ["o onion", "o Tony's seasoning", "o cumin", "x mozzarella"], "medium fills four rows")
precondition(!mediumLayout.showsOverflow)

// A long list never shows checked rows, reserves the "more" line and counts
// what is hidden. A header is never left without an item beneath it.
let long = (1...12).map { item("a\($0)", recipe: "Adobo") } + [item("done", checked: true)]
let longLayout = HafaWidgetListLayout.make(items: long, availableHeight: 300, metrics: large, showsHeaders: true)
precondition(longLayout.rows.count == 9, "\(describe(longLayout))") // header + 8 items + overflow = 288
precondition(longLayout.hiddenUncheckedCount == 4)
precondition(!describe(longLayout).contains("x done"))
let tight = HafaWidgetListLayout.make(
  items: [item("a", recipe: "Adobo"), item("b", recipe: "Kelaguen")],
  availableHeight: 54 + 24 + 20,
  metrics: large,
  showsHeaders: true
)
expect(describe(tight), ["v Adobo (1)", "o a"], "no orphaned header")
precondition(tight.hiddenUncheckedCount == 1)

// A lone "Added by hand" group needs no header.
expect(
  describe(.make(items: [item("rice"), item("eggs")], availableHeight: 300, metrics: large, showsHeaders: true)),
  ["o rice", "o eggs"],
  "no header for ungrouped items"
)

// A long list keeps what was added by hand at the top, in every size.
let longMixed = (1...12).map { item("a\($0)", recipe: "Adobo") } + [item("rice"), item("eggs")]
expect(
  describe(.make(items: longMixed, availableHeight: 104, metrics: medium, showsHeaders: true)),
  ["v Added by hand (2)", "o rice", "o eggs"],
  "medium keeps hand-added items first"
)
precondition(HafaWidgetListLayout.make(items: longMixed, availableHeight: 104, metrics: medium, showsHeaders: true).hiddenUncheckedCount == 12)
precondition(HafaWidgetListLayout.preview(items: longMixed, limit: 3).map(\.id) == ["rice", "eggs", "a1"])
// With nothing added by hand, the group isn't there at all.
precondition(!describe(longLayout).contains { $0.contains("Added by hand") })

// All done: checked rows fill the space so the last tap can be undone.
expect(
  describe(.make(items: [item("rice", checked: true)], availableHeight: 100, metrics: medium, showsHeaders: false)),
  ["x rice"],
  "all-checked list still shows recent checks"
)
precondition(HafaWidgetListLayout.make(items: [], availableHeight: 300, metrics: large, showsHeaders: true).rows.isEmpty)

// The small preview follows the list order and skips checked items.
precondition(HafaWidgetListLayout.preview(items: leonsList, limit: 3).map(\.id) == ["onion", "Tony's seasoning", "cumin"])

// Amounts read like the app's secondary line and ignore blanks.
precondition(item("x", quantity: "2", unit: "cups").amountText == "2 cups")
precondition(item("x", quantity: " ", unit: nil).amountText == nil)
precondition(item("x", quantity: "3", unit: "null").amountText == "3")

// Folding: a folded group keeps its header and count, frees its rows for the
// next group, and is not counted as hidden by the "more" line.
let folded = HafaWidgetListLayout.make(
  items: leonsList,
  collapsedKeys: ["recipe:id-Lasagna My Way"],
  availableHeight: 300,
  metrics: large,
  showsHeaders: true
)
expect(
  describe(folded),
  ["v Added by hand (1)", "o onion", "> Lasagna My Way (2)", "# Checked", "x mozzarella", "x Eggplant", "x garlic powder"],
  "folded group shows only its header"
)
precondition(folded.hiddenUncheckedCount == 0)

// Medium groups too, so a group folded anywhere reads the same in medium.
let foldedLong = (1...12).map { item("a\($0)", recipe: "Adobo") } + [item("b1", recipe: "Kelaguen"), item("b2", recipe: "Kelaguen")]
expect(
  describe(.make(items: foldedLong, collapsedKeys: ["recipe:id-Adobo"], availableHeight: 104, metrics: medium, showsHeaders: true)),
  ["> Adobo (12)", "v Kelaguen (2)", "o b1", "o b2"],
  "medium shows the folded group's count and the next group's items"
)
let unfoldedMedium = HafaWidgetListLayout.make(items: foldedLong, availableHeight: 104, metrics: medium, showsHeaders: true)
expect(describe(unfoldedMedium), ["v Adobo (12)", "o a1", "o a2", "o a3"], "medium unfolded fills with the first group")
precondition(unfoldedMedium.hiddenUncheckedCount == 11)

// When every group is folded, recent checks still fill the space for undo.
let allFolded = HafaWidgetListLayout.make(
  items: leonsList,
  collapsedKeys: ["recipe:id-Lasagna My Way", "other-items"],
  availableHeight: 300,
  metrics: large,
  showsHeaders: true
)
expect(Array(describe(allFolded).prefix(3)), ["> Added by hand (1)", "> Lasagna My Way (2)", "# Checked"], "all folded")

// A lone "Added by hand" list has no header, so a stale fold cannot hide it.
expect(
  describe(.make(items: [item("rice")], collapsedKeys: ["other-items"], availableHeight: 300, metrics: large, showsHeaders: true)),
  ["o rice"],
  "ungrouped items ignore a fold"
)

// A folded header that does not fit counts its items as hidden.
let noRoom = HafaWidgetListLayout.make(
  items: [item("a", recipe: "Adobo"), item("b", recipe: "Kelaguen")],
  collapsedKeys: ["recipe:id-Kelaguen"],
  availableHeight: 24 + 30 + 20,
  metrics: HafaWidgetRowMetrics(item: 30, header: 24, overflow: nil),
  showsHeaders: true
)
expect(describe(noRoom), ["v Adobo (1)", "o a"], "folded header needs room too")
precondition(noRoom.hiddenUncheckedCount == 1)

// Too short for a header and an item: plain rows instead of an empty widget.
expect(
  describe(.make(items: foldedLong, availableHeight: 60, metrics: HafaWidgetRowMetrics(item: 40, header: 45, overflow: nil), showsHeaders: true)),
  ["o a1"],
  "header-less fallback at the largest sizes"
)

// Store: the widget toggles a fold for its own list only, records when, and
// an older app copy never overwrites a newer widget fold.
let storeDirectory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
try! FileManager.default.createDirectory(at: storeDirectory, withIntermediateDirectories: true)
defer { try? FileManager.default.removeItem(at: storeDirectory) }
let store = HafaWidgetStore(directory: storeDirectory)
let storeSnapshot = HafaWidgetSnapshot(
  accountScopeID: "scope",
  list: HafaWidgetList(id: "list-1", name: "Grocery List", isShared: false, revision: 1, createdAt: "", updatedAt: ""),
  items: leonsList, total: leonsList.count, unchecked: 3, checked: 3, serverTime: ""
)
try! store.mutateState { state in
  state.accountScopeID = "scope"
  state.snapshot = storeSnapshot
  // Left by the retired paging widget, without a time.
  state.collapsedSectionKeys = ["recipe:id-Old"]
}
precondition(try! store.readState().currentCollapsedSectionKeys.isEmpty, "untimed keys are ignored")
precondition(try! store.toggleCollapsedSection(accountScopeID: "scope", listID: "other-list", key: "other-items") == false)
let foldTime = Date(timeIntervalSince1970: 1_000)
precondition(try! store.toggleCollapsedSection(accountScopeID: "scope", listID: "list-1", key: "recipe:id-Lasagna My Way", now: foldTime))
var foldState = try! store.readState()
precondition(foldState.currentCollapsedSectionKeys == ["recipe:id-Lasagna My Way"])
precondition(foldState.collapsedSectionsUpdatedAt == 1_000_000)
precondition(foldState.shouldUseCachedTimeline(at: foldTime), "a fold redraws from the cache")
precondition(try! store.setCollapsedSections(accountScopeID: "scope", listID: "list-1", keys: [], updatedAt: 999_999) == false, "older app copy is ignored")
precondition(try! store.setCollapsedSections(accountScopeID: "scope", listID: "list-1", keys: ["other-items"], updatedAt: 1_000_001))
precondition(try! store.setCollapsedSections(accountScopeID: "scope", listID: "other-list", keys: [], updatedAt: 2_000_000) == false)
foldState = try! store.readState()
precondition(foldState.currentCollapsedSectionKeys == ["other-items"])
precondition(try! store.toggleCollapsedSection(accountScopeID: "scope", listID: "list-1", key: "other-items", now: Date(timeIntervalSince1970: 1_001)))
precondition(try! store.readState().currentCollapsedSectionKeys.isEmpty)

// A shared list has the same ID for every member. Another account's app, or
// a stale widget button drawn for it, must not fold this account's view.
precondition(try! store.setCollapsedSections(accountScopeID: "other-account", listID: "list-1", keys: ["recipe:id-Lasagna My Way"], updatedAt: 3_000_000) == false)
precondition(try! store.toggleCollapsedSection(accountScopeID: "other-account", listID: "list-1", key: "recipe:id-Lasagna My Way") == false)
precondition(try! store.setCollapsedSections(accountScopeID: "", listID: "list-1", keys: [], updatedAt: 3_000_000) == false)
precondition(try! store.readState().currentCollapsedSectionKeys.isEmpty, "other accounts leave folds alone")
// Only short section keys are accepted from the app.
precondition(try! store.setCollapsedSections(accountScopeID: "scope", listID: "list-1", keys: [String(repeating: "k", count: 513)], updatedAt: 3_000_000) == false)
precondition(try! store.setCollapsedSections(accountScopeID: "scope", listID: "list-1", keys: [""], updatedAt: 3_000_000) == false)
precondition(try! store.setCollapsedSections(accountScopeID: "scope", listID: "list-1", keys: [], updatedAt: .nan) == false)

// An upgraded app folded "Lasagna My Way" by its title. It publishes the
// section key instead, so one widget tap unfolds the same group. The widget
// it upgrades alongside has never recorded a fold.
try! store.mutateState { state in
  state.collapsedSectionKeys = nil
  state.collapsedSectionsUpdatedAt = nil
}
precondition(try! store.setCollapsedSections(accountScopeID: "scope", listID: "list-1", keys: ["recipe:id-Lasagna My Way"], updatedAt: 0))
precondition(try! store.readState().currentCollapsedSectionKeys == ["recipe:id-Lasagna My Way"])
expect(
  describe(.make(items: leonsList, collapsedKeys: Set(try! store.readState().currentCollapsedSectionKeys), availableHeight: 300, metrics: large, showsHeaders: true)).prefix(3).map { $0 },
  ["v Added by hand (1)", "o onion", "> Lasagna My Way (2)"],
  "a migrated title fold draws folded on the widget"
)
precondition(try! store.toggleCollapsedSection(accountScopeID: "scope", listID: "list-1", key: "recipe:id-Lasagna My Way", now: Date(timeIntervalSince1970: 4_000)))
precondition(try! store.readState().currentCollapsedSectionKeys.isEmpty)

print("Grocery widget layout fixtures passed")
