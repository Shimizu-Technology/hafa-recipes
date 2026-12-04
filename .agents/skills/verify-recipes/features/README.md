# Håfa Recipes verification map

Run Launch and Doctor in [verify-recipes](../SKILL.md). Use synthetic fixtures
and fresh accessibility references after navigation. Record each case and
entry point separately on iOS 18.5 and 26.5.

| Case | Feature |
| --- | --- |
| `sign-in` | [Development account and library](account.md) |
| `manual-copy`, `import-link`, `import-text`, `import-image`, `import-share`, `review` | [Capture and review](capture.md) |
| `find`, `collection`, `share-link`, `offline` | [Library, sharing, and offline recipes](library.md) |
| `plan`, `shop`, `pantry`, `grocery-household` | [Meal planning, groceries, and pantry](planning.md) |
| `copy-steps`, `cook`, `timer` | [Recipe detail and Cook Mode](cooking.md) |

Start with `sign-in` and `manual-copy` on both runtimes. The smoke covers the
manual write, reopened detail, ingredients clipboard, and database row. Mark
the other cases `not_run` until individually driven. Record a missing required
control, fixture, or provider as blocked on the tested build.
