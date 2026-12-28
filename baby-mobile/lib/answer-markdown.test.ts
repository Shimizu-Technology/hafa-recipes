import { expect, it } from "vitest";
import { answerMarkdown, answerRuns } from "./answer-markdown";

it("reads an answer's headings, paragraphs, bullets and steps in order", () => {
  expect(answerMarkdown("**Probably yes.** She’s gaining.\n\n## Feeds\n- 8 feeds\n- 6 wet diapers\n\n1. Burp her\n2. Hold her up\n\nCall if it’s green.")).toEqual([
    { kind: "paragraph", text: "**Probably yes.** She’s gaining." },
    { kind: "heading", text: "Feeds" },
    { kind: "list", items: [{ marker: "•", text: "8 feeds" }, { marker: "•", text: "6 wet diapers" }] },
    { kind: "list", items: [{ marker: "1.", text: "Burp her" }, { marker: "2.", text: "Hold her up" }] },
    { kind: "paragraph", text: "Call if it’s green." },
  ]);
});
it("keeps one list together across blank lines, and a wrapped line with its item", () => {
  expect(answerMarkdown("- One\n\n- Two\n  carries on\n\nAfter")).toEqual([
    { kind: "list", items: [{ marker: "•", text: "One" }, { marker: "•", text: "Two carries on" }] }, { kind: "paragraph", text: "After" },
  ]);
});
it("shows what it doesn't know as words, and drops only rules and fences", () => {
  expect(answerMarkdown("| a | b |\n---\n-5 to 3\n3.5 oz is fine")).toEqual([
    { kind: "paragraph", text: "| a | b |" }, { kind: "paragraph", text: "-5 to 3\n3.5 oz is fine" },
  ]);
  expect(answerMarkdown(" \n\n")).toEqual([]);
});
it("sets a sub-point in under its step without splitting the steps, and drops a quote's mark", () => {
  expect(answerMarkdown("1. Burp her\n - Upright works\n2. Rest\n\n> One quiet day is fine.\n\n> 100.4 is a fever")).toEqual([
    { kind: "list", items: [{ marker: "1.", text: "Burp her" }, { marker: "•", text: "Upright works", inset: true }, { marker: "2.", text: "Rest" }] },
    { kind: "paragraph", text: "One quiet day is fine." }, { kind: "paragraph", text: "> 100.4 is a fever" },
  ]);
});
it("keeps a comparison's sign, and a list that all starts further in at one level", () => {
  expect(answerMarkdown(">= 100.4°F is a fever\n\n> .5 oz")).toEqual([{ kind: "paragraph", text: ">= 100.4°F is a fever" }, { kind: "paragraph", text: "> .5 oz" }]);
  expect(answerMarkdown("  - One\n  - Two\n    - In")).toEqual([
    { kind: "list", items: [{ marker: "•", text: "One" }, { marker: "•", text: "Two" }, { marker: "•", text: "In", inset: true }] },
  ]);
});
it("reads a heading's own # and never stalls on a long run of marks", () => {
  expect(answerMarkdown("## C# ##\n## Vitamin D#")).toEqual([{ kind: "heading", text: "C#" }, { kind: "heading", text: "Vitamin D#" }]);
  const started = performance.now();
  for (const run of ["# x" + "#".repeat(20_000) + "y", "# x" + " ".repeat(20_000) + "y", ">" + " ".repeat(20_000) + "5", "> ".repeat(10_000) + "5",
    "*".repeat(20_001), " *a".repeat(7_000), "**a".repeat(7_000), "# #".repeat(7_000)]) for (const block of answerMarkdown(run)) if (block.kind !== "list") answerRuns(block.text);
  expect(performance.now() - started).toBeLessThan(1_000);
});
it("finds the bold words and leaves no mark showing", () => {
  expect(answerRuns("She’s **3.98 kg** now")).toEqual([{ text: "She’s ", bold: false }, { text: "3.98 kg", bold: true }, { text: " now", bold: false }]);
  expect(answerRuns("**Open and *soft* `code` 2 * 3 * 4")).toEqual([{ text: "Open and soft code 2 * 3 * 4", bold: false }]);
});
