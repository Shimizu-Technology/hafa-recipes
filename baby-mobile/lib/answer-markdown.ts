/** The simple Markdown Ask writes: headings, paragraphs, bullets or steps with one level under them, and bold. */
export type AnswerBlock =
  | { kind: "heading"; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "list"; items: { marker: string; text: string; inset?: true }[] };
export type AnswerRun = { text: string; bold: boolean };

const heading = /^#{1,6}\s+(.+)$/;
const bullet = /^[-*+•]\s+(.+)$/;
const step = /^(\d{1,3})[.)]\s+(.+)$/;
const rule = /^(?:-{3,}|\*{3,}|_{3,}|`{3,}\w*)$/;

/** "> Words" without its mark. ">= 100.4" is a comparison, and stays. */
function unquoted(line: string) {
  const words = line.startsWith(">") ? line.replace(/^[>\s]+/, "") : line;
  return /^(?:=|\.?\d)/.test(words) ? line : words;
}

/** Every line is kept: one this doesn't know is a paragraph, never dropped. */
export function answerMarkdown(text: string): AnswerBlock[] {
  const blocks: AnswerBlock[] = [];
  // Whether the next plain line carries on the paragraph or list item above it.
  let open = false;
  // How far in the list above starts: a point set further in belongs to the item before it.
  let listIndent = 0;
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    const line = unquoted(raw.trim()), last = blocks.at(-1);
    if (!line || rule.test(line)) {
      open = false;
      continue;
    }
    const title = heading.exec(line), point = bullet.exec(line), numbered = step.exec(line);
    if (title) {
      blocks.push({ kind: "heading", text: title[1].replace(/\s#+$/, "").trim() });
      open = false;
    } else if (point || numbered) {
      const item = point ? { marker: "•", text: point[1] } : { marker: `${numbered![1]}.`, text: numbered![2] };
      // A blank line between two items of one list doesn't split it, and a point set in under an item stays with it.
      if (last?.kind === "list" && raw.search(/\S/) > listIndent) last.items.push({ ...item, inset: true });
      else if (last?.kind === "list" && (last.items[0].marker === "•") === !!point) last.items.push(item);
      else {
        blocks.push({ kind: "list", items: [item] });
        listIndent = raw.search(/\S/);
      }
      open = true;
    } else if (open && last?.kind === "list") {
      last.items.at(-1)!.text += ` ${line}`;
    } else if (open && last?.kind === "paragraph") {
      last.text += `\n${line}`;
    } else {
      blocks.push({ kind: "paragraph", text: line });
      open = true;
    }
  }
  return blocks;
}

/** A line's words with its bold parts, and no mark left showing. */
export function answerRuns(line: string): AnswerRun[] {
  return line.split(/(\*\*[^*\n]+\*\*|__[^_\n]+__)/).flatMap((piece): AnswerRun[] => {
    const bold = /^(\*\*|__)([^\n]+)\1$/.exec(piece);
    const words = (bold ? bold[2] : piece).replace(/\*\*|__|`/g, "").replace(/(^|[\s(])[*_](\S(?:[^*_\n]*\S)?)[*_](?=[\s).,;:!?]|$)/g, "$1$2");
    return words ? [{ text: words, bold: !!bold }] : [];
  });
}
