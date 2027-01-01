import { Linking, Text, View, useWindowDimensions } from "react-native";
import { answerMarkdown, answerRuns } from "../lib/answer-markdown";
import { answerParts, openableSources } from "@/lib/ask-sources";
import type { WebSource } from "@/lib/models";
import { Copy, Grouped, Icon, Row, fonts, useColors, useToast, type IconName } from "./ui";
import { wordsScale } from "../lib/text-limit";

function useOpenLink() {
  const toast = useToast();
  return (url: string) => void Linking.openURL(url).catch(() => toast("This device couldn’t open that link."));
}

const caveat = "This only reflects what’s logged in the app.";
export const RICH_ANSWER_LABELS = ["Feeds", "Diapers", "Sleep", "Spit-up", "Pumping", "Growth", "Latest", "Next", "Logged"] as const;
const label = new RegExp(`^\\*\\*(${RICH_ANSWER_LABELS.join("|")})\\*\\*: `);
type RichLabel = typeof RICH_ANSWER_LABELS[number];
/** The care-log glyphs (kindIcon in record-row) for each labelled line of a day summary. */
const labelIcon: Record<RichLabel, IconName> = {
  Feeds: "care:baby-bottle-outline", Diapers: "care:diaper-outline", Sleep: "moon-outline", "Spit-up": "water-outline",
  Pumping: "care:cup-water", Growth: "trending-up-outline", Latest: "time-outline", Next: "notifications-outline", Logged: "list-outline",
};
/**
 * The day lines our API writes (feeds_line, diapers_line and spit_up_line in api/app/domains/baby/ask_layout.py): one
 * pattern per shape, the whole line consumed, the count and its noun first. Only a line of one of these shapes shows a
 * count; any other line, a model's included, is all detail.
 */
const n = "[1-9][0-9]*", amount = "[0-9][0-9,]*(?:\\.[0-9])? (?:mL|oz)", milk = `(?:${amount}|about ${amount} \\(${amount}\\))`,
  time = `(?:under 1 minute|(?:about )?(?:${n} hours?(?: ${n} minutes?)?|${n} minutes?))`,
  bottles = `${n} (?:formula |breast milk )?bottles?`, nursed = `(?:${time} nursing(?: in ${n} breastfeeds?)?|${n} breastfeeds?)`, unended = `(?:, ${n} with no end time)?`;
const shapes: Partial<Record<RichLabel, RegExp[]>> = Object.fromEntries(Object.entries({
  Feeds: [
    `(${n}) ((?:formula |breast milk )?bottles?), (?:${milk} in all|no amounts logged)`,
    `(${n}) (breastfeeds?)(?:, ${time} nursing)?${unended}`,
    `(${n}) (feeds?)(?:, (?:(?:${milk} in )?${bottles}(?: and ${nursed})?|${nursed}))?${unended}`,
  ],
  Diapers: [
    "(1) (change)(?:, (?:pee and poo|pee|poo|dry))?",
    `(${n}) (changes)(?:, (?:(?:${n} pee and ${n} poo(?: \\(${n} with both\\))?|${n} pee|${n} poo)(?:, ${n} dry)?|${n} dry))?`,
  ],
  "Spit-up": [`(${n}) (spit-ups?|vomits?)(?:, ${n} most of a feed)?(?:, ${n} with blood or green/yellow)?`],
}).map(([kind, list]) => [kind, list.map((shape) => new RegExp(`^${shape}\\.$`))]));
/** Never quieter than the rest of the answer. */
const alarming = /\b(?:blood\w*|green|yellow|vomit\w*)\b/i;
const citation = /\[(S[0-9]+)\]/g;
const ordered = /^(?:[0-9]+|\p{L}|[ivxlcdmIVXLCDM]{2,})[.)] /u;
const ignorable = /[\p{Cf}\u034f\u115f-\u1160\u17b4-\u17b5\u180b-\u180f\u2060-\u206f\u3164\ufe00-\ufe0f\uffa0\ufff0-\ufff8\u{e0000}-\u{e0fff}]/gu;
const separators = /\r\n?|[\u2028\u2029\x85\x0b\x0c]/g;
const horizontalSpace = /[\t\x1c-\x1f\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/g;
const controls = /[\x00-\x09\x0b-\x1f\x7f-\x9f]/g;

function normalizeAnswer(text: string) {
  return text.replace(separators, "\n").replace(horizontalSpace, " ").replace(ignorable, "").replace(controls, "");
}

function validBody(text: string, offered: Set<string>) {
  for (const ref of text.matchAll(citation)) if (!offered.has(ref[1])) return false;
  const words = text.replace(citation, " ");
  if (!text || /^[ +\-]/.test(text) || text.endsWith(" ") || ordered.test(text)) return false;
  const characters = words.replace(/(?<=[0-9])[:–](?=[0-9])/g, " ");
  // A newer JS Unicode table may accept extra letters. The API validates every draft before sending it.
  return /[\p{L}0-9]/u.test(characters) && /^[\p{L}0-9 .,;'’"“”()%/?!&+\-]+$/u.test(characters);
}

function answerBlocks(text: string, sources: WebSource[] = []) {
  const blocks: { lines: string[]; bullets: boolean }[] = [];
  let current: typeof blocks[number] | undefined;
  const rows = normalizeAnswer(text).split("\n");
  if (!rows[0] || !rows.at(-1) || (rows.length === 1 && !rows[0].startsWith("- "))) return null;
  const offered = new Set(sources.flatMap((source) => source.ref ? [source.ref] : []));
  for (const [index, line] of rows.entries()) {
    if (!line) {
      current = undefined;
      continue;
    }
    const bullets = line.startsWith("- ");
    const words = bullets ? line.slice(2) : line;
    const body = bullets ? words.replace(label, "") : words;
    if (!validBody(body, offered)) return null;
    if (body === caveat && (bullets || index < 2 || rows[index - 1] || index !== rows.length - 1)) return null;
    if (!current || current.bullets !== bullets) {
      current = { lines: [], bullets };
      blocks.push(current);
    }
    current.lines.push(words);
  }
  return blocks;
}

/** A bullet block in published order: runs of two or more labelled lines next to each other, and everything else. */
function dayRuns(lines: string[]) {
  const runs: { card: boolean; lines: string[] }[] = [];
  for (const line of lines) {
    const labelled = label.test(line), last = runs.at(-1);
    if (last && last.card === labelled) last.lines.push(line); else runs.push({ card: labelled, lines: [line] });
  }
  // A labelled line on its own is a bullet, and joins the bullets around it.
  return runs.map((run) => run.card && run.lines.length < 2 ? { card: false, lines: run.lines } : run)
    .reduce<typeof runs>((all, run) => {
      const last = all.at(-1);
      if (last && !last.card && !run.card) last.lines.push(...run.lines); else all.push(run);
      return all;
    }, []);
}

/** The answer's words. Web references inside them open their page. */
export function AnswerText({ text, richText, markdown, sources }: { text: string; richText?: string; markdown?: string; sources?: WebSource[] }) {
  const c = useColors(), open = useOpenLink(), { fontScale, width } = useWindowDimensions();
  const links = (line: string, allowBareLinks = true) => answerParts(line, sources, { allowBareLinks }).map((part, index) => part.url
    ? <Text key={index} accessibilityRole="link" onPress={() => open(part.url!)} style={{ color: c.accentText, fontFamily: fonts.semibold }}>{part.text}</Text>
    : part.text);
  const inline = (line: string) => {
    const matched = label.exec(line);
    return matched ? <><Text style={{ fontFamily: fonts.semibold }}>{matched[1]}</Text>{links(`: ${line.slice(matched[0].length)}`, false)}</> : links(line, false);
  };
  const written = markdown ? answerMarkdown(markdown) : [];
  if (written.length) {
    const words = (line: string) => answerRuns(line).map((run, index) => run.bold
      ? <Text key={index} style={{ fontFamily: fonts.semibold }}>{links(run.text, false)}</Text>
      : <Text key={index}>{links(run.text, false)}</Text>);
    return <View style={{ gap: 12 }}>
      {written.map((block, index) => block.kind === "heading"
        ? <View key={index} accessible accessibilityRole="header" style={{ paddingTop: index ? 6 : 0 }}><Copy kind="label">{words(block.text)}</Copy></View>
        : block.kind === "paragraph" ? <Copy key={index}>{words(block.text)}</Copy>
          : <View key={index} style={{ gap: 8 }}>
            {block.items.map(({ marker, text: item, inset }, row) => <View key={row} style={{ flexDirection: "row", gap: 10, paddingStart: inset ? 32 : 4 }}>
              {/* A step's number is read out; a dot isn't. */}
              {marker === "•" ? <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden><Copy>{marker}</Copy></View> : <View style={{ minWidth: 18 * wordsScale(17, fontScale, width) }}><Copy numeric>{marker}</Copy></View>}
              <View style={{ flex: 1 }}><Copy>{words(item)}</Copy></View>
            </View>)}
          </View>)}
    </View>;
  }
  const blocks = richText ? answerBlocks(richText, sources) : null;
  if (!blocks?.length) return <Copy>{links(text)}</Copy>;
  const bulletList = (lines: string[], key: number | string) => <View key={key} style={{ gap: 4 }}>
    {lines.map((line, row) => <View key={row} style={{ flexDirection: "row", gap: 8, paddingStart: 4 }}>
      <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden><Copy>•</Copy></View>
      <View style={{ flex: 1 }}><Copy>{inline(line)}</Copy></View>
    </View>)}
  </View>;
  return <View style={{ gap: 10 }}>
    {blocks.map(({ lines, bullets }, index) => {
      const paragraph = lines.join("\n");
      // A day summary: each run of two or more labelled lines next to each other is one card. Every other line stays
      // where it was published, as a bullet.
      const runs = bullets ? dayRuns(lines) : [];
      if (runs.some((run) => run.card)) return <View key={index} style={{ gap: 10 }}>
        {runs.map((run, at) => run.card
          ? <Grouped key={at}>{run.lines.map((line, row) => {
            const matched = label.exec(line)!;
            return <DayRow key={row} name={matched[1] as RichLabel} body={line.slice(matched[0].length)} sources={sources} />;
          })}</Grouped>
          : bulletList(run.lines, at))}
      </View>;
      if (bullets) return bulletList(lines, index);
      return index === blocks.length - 1 && index > 0 && paragraph === caveat
        ? <Copy key={index} kind="small" tone="muted">{paragraph}</Copy>
        : <Copy key={index}>{lines.map((line, row) => <Text key={row}>{row ? "\n" : ""}{inline(line)}</Text>)}</Copy>;
    })}
  </View>;
}

/**
 * How a labelled line splits for its row: a count only for a line of one of the API's own shapes ("8 feeds, 420 mL…"),
 * whose number and noun then move to the right, the rest staying as the detail. Anything else is all detail.
 */
export function dayRowParts(name: RichLabel, body: string): { empty: boolean; count?: string; noun?: string; detail?: string } {
  if (/^Nothing logged\.?$/.test(body)) return { empty: true, detail: body };
  const matched = shapes[name]?.map((shape) => shape.exec(body)).find(Boolean);
  if (!matched) return { empty: false, detail: body };
  const [, count, noun] = matched, rest = body.slice(`${count} ${noun}, `.length);
  // Its first word gets a capital: "about", "no", "under", "pee", "poo" or "dry"; a number stays as it is.
  return { empty: false, count, noun, detail: body === `${count} ${noun}.` ? undefined : rest.charAt(0).toUpperCase() + rest.slice(1) };
}

/** The letters in the longer line when `text` is set on two lines as evenly as its words allow. */
const twoLines = (text: string) => {
  const words = text.split(" ");
  return Math.min(text.length, ...words.slice(1).map((_, at) => Math.max(words.slice(0, at + 1).join(" ").length, words.slice(at + 1).join(" ").length)));
};
const longestWord = (text: string) => Math.max(0, ...text.split(/\s+/).map((word) => word.length));
/** Roughly how wide DM Sans sets `chars` letters at `size` points and this text size; on the generous side. */
const setWidth = (chars: number, size: number, fontScale: number) => chars * size * 0.6 * fontScale;
/**
 * The largest text size at which `text`'s longest word still fits in `room` points, as a font-size cap; 0 when it fits
 * as she has it set. A word is never broken in the middle: it gets a little smaller instead.
 */
function wordFit(text: string, size: number, room: number, fontScale: number) {
  const most = room / setWidth(longestWord(text), size, 1);
  return most + 1e-9 < fontScale ? Math.max(1, Math.floor(most * 100) / 100) : 0;
}
/** The page's side gutters and the row's own padding, out of the window's width (the page stops at 720). */
const rowInner = (width: number) => Math.min(width, 720) - 64;

/**
 * Where a day row's pieces go at this width and text size. At 2× and up the words take the whole width under the icon,
 * as Row does; the count sits at the right only when it and the longest words beside it both fit, and goes under the
 * words otherwise. It takes up to about a third of the row, or more when the words still fit on one line beside it
 * ("8 formula bottles" next to "215 mL in all."); a long noun beside longer words goes on two lines.
 */
export function dayRowLayout(name: RichLabel, body: string, width: number, fontScale: number) {
  const { empty, count, noun, detail = "" } = dayRowParts(name, body), inner = rowInner(width), full = fontScale >= 2;
  const words = full ? inner : inner - 56;
  const numbered = setWidth(count?.length ?? 1, 20, fontScale), oneLine = setWidth((noun ?? "").length, 14, fontScale);
  const wide = Math.max(numbered, oneLine), beside = (taken: number) => words - 12 - taken >= setWidth(detail.length, 14, fontScale);
  const counted = !count && !empty ? 0 : wide <= words * 0.35 || beside(wide) ? wide
    : Math.max(numbered, setWidth(twoLines(noun ?? ""), 14, fontScale));
  const side = !full && counted > 0 && (counted <= words * 0.35 || beside(counted))
    && words - 12 - counted >= Math.max(setWidth(longestWord(name), 17, fontScale), setWidth(longestWord(detail), 14, fontScale));
  const text = side ? words - 12 - counted : words;
  // Only a noun set on two lines is held to its room: a number, a dash or one word never is.
  return { full, side, wrap: side && counted < wide, rooms: { name: text, detail: text, count: side ? counted : words },
    limits: { name: wordFit(name, 17, text, fontScale), detail: wordFit(detail, 14, text, fontScale),
      // Beside the words the count already has the room it needs.
      count: side ? 0 : wordFit(count ?? "", 20, words, fontScale), noun: side ? 0 : wordFit(noun ?? "", 14, words, fontScale) } };
}

/** One kind of the day: its glyph, its name, the line's words under it, and its count at the right. Read as one sentence. */
function DayRow({ name, body, sources }: { name: RichLabel; body: string; sources?: WebSource[] }) {
  const c = useColors(), open = useOpenLink(), { fontScale, width } = useWindowDimensions();
  const { empty, count, noun, detail } = dayRowParts(name, body), { full, side, wrap, rooms, limits } = dayRowLayout(name, body, width, fontScale);
  const parts = answerParts(body, sources, { allowBareLinks: false });
  const linked = parts.filter((part) => part.url);
  const words = detail ? answerParts(detail, sources, { allowBareLinks: false }).map((part, index) => part.url
    ? <Text key={index} accessibilityRole="link" onPress={() => open(part.url!)} style={{ color: c.accentText, fontFamily: fonts.semibold }}>{part.text}</Text>
    : part.text) : null;
  // Blood, green or yellow, or vomit: read in the answer's own colour, never quieter.
  const quiet = empty || !alarming.test(body) ? "muted" : undefined;
  const tile = empty ? c.soft : c.placeholder, ink = empty ? c.muted : c.placeholderInk;
  return <View accessible accessibilityRole="text" accessibilityLabel={`${name}: ${parts.map((part) => part.text).join("")}`}
    accessibilityActions={linked.length ? linked.map((part, index) => ({ name: `link${index}`, label: `Open reference ${part.text.replace(/[[\]]/g, "")}` })) : undefined}
    onAccessibilityAction={({ nativeEvent }) => {
      const part = linked.find((_, index) => nativeEvent.actionName === `link${index}`);
      if (part) open(part.url!);
    }}
    style={{ minHeight: 68, paddingVertical: 14, paddingHorizontal: 16, flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", gap: 12, backgroundColor: c.surface }}>
    <View style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
      <View style={{ width: 40, height: 40, borderRadius: 14, backgroundColor: tile, alignItems: "center", justifyContent: "center" }}>
        <Icon name={labelIcon[name]} size={20} color={ink} />
      </View>
    </View>
    <View style={{ ...(full ? { flexBasis: "100%" } : { flex: 1 }), minWidth: 0, gap: 2 }}>
      <Copy kind="label" tone={empty ? "muted" : undefined} limit={limits.name}>{name}</Copy>
      {!!words && <Copy kind="small" tone={quiet} limit={limits.detail}>{words}</Copy>}
    </View>
    {/* Under the words, "Nothing logged" already says it: no dash on a line of its own. */}
    {/* A new view when it moves or its noun wraps: iOS keeps a width that a style no longer sets. */}
    {(count || (empty && side)) && <View key={`${side}:${wrap}`} style={side ? { alignItems: "flex-end" }
      : { flexBasis: "100%", paddingStart: full ? 0 : 56, flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: 6 }}>
      <Text key={fontScale} maxFontSizeMultiplier={limits.count} style={{ fontFamily: empty ? fonts.medium : fonts.semibold, fontSize: 20, lineHeight: 26, fontVariant: ["tabular-nums"], color: empty ? c.muted : c.text }}>
        {empty ? "–" : count}
      </Text>
      {!!noun && <Text key={`noun:${fontScale}:${wrap}`} maxFontSizeMultiplier={limits.noun} style={{ fontFamily: fonts.regular, fontSize: 14, lineHeight: 19, color: quiet ? c.muted : c.text, textAlign: side ? "right" : "left", ...(wrap ? { maxWidth: rooms.count } : {}) }}>{noun}</Text>}
    </View>}
  </View>;
}

function SourceList({ heading, sources }: { heading: string; sources: WebSource[] }) {
  const open = useOpenLink();
  if (!sources.length) return null;
  return <View style={{ gap: 8 }}>
    <Copy kind="small" tone="muted">{heading}</Copy>
    <Grouped>{sources.map((source) => <Row key={source.url} title={source.title} detail={source.domain}
      icon="open-outline" hint="Opens this page in your browser" onPress={() => open(source.url)} />)}</Grouped>
  </View>;
}

/** Where web findings came from, kept apart from her own entries. Every search uses the trusted list. */
export function WebSources({ sources }: { sources?: WebSource[] }) {
  return <SourceList heading="From trusted sources" sources={openableSources(sources)} />;
}
