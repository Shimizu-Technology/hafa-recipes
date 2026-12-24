import { Linking, Text, View, useWindowDimensions } from "react-native";
import { answerParts, openableSources } from "@/lib/ask-sources";
import type { WebSource } from "@/lib/models";
import { Copy, Grouped, Icon, Row, fonts, useColors, useToast, type IconName } from "./ui";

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
  Feeds: "care:baby-bottle-outline", Diapers: "care:human-baby-changing-table", Sleep: "moon-outline", "Spit-up": "water-outline",
  Pumping: "water-outline", Growth: "trending-up-outline", Latest: "time-outline", Next: "notifications-outline", Logged: "list-outline",
};
/** Only these lines lead with a tally of the day ("8 feeds, …"); Latest, Next, Growth and Logged never get a count. */
const tallied = new Set<RichLabel>(["Feeds", "Diapers", "Sleep", "Spit-up", "Pumping"]);
/** A whole number and its plain noun, then the rest after a comma, or the end. "10 hours 12 minutes over…" isn't one. */
const tally = /^([0-9]+) ([a-z]+(?:[ -][a-z]+){0,2})(?:, (.+)|\.)?$/;
const measure = /^(?:oz|ml|g|kg|lb|lbs|min|mins|minute|minutes|hr|hrs|hour|hours|second|seconds|day|days|week|weeks|month|months|percent)\b/;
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

/** The answer's words. Web references inside them open their page. */
export function AnswerText({ text, richText, sources }: { text: string; richText?: string; sources?: WebSource[] }) {
  const c = useColors(), open = useOpenLink();
  const links = (line: string, allowBareLinks = true) => answerParts(line, sources, { allowBareLinks }).map((part, index) => part.url
    ? <Text key={index} accessibilityRole="link" onPress={() => open(part.url!)} style={{ color: c.accentText, fontFamily: fonts.semibold }}>{part.text}</Text>
    : part.text);
  const inline = (line: string) => {
    const matched = label.exec(line);
    return matched ? <><Text style={{ fontFamily: fonts.semibold }}>{matched[1]}</Text>{links(`: ${line.slice(matched[0].length)}`, false)}</> : links(line, false);
  };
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
      const labelled = bullets ? lines.flatMap((line) => {
        const matched = label.exec(line);
        return matched ? [{ name: matched[1] as RichLabel, body: line.slice(matched[0].length) }] : [];
      }) : [];
      // A day summary: its labelled lines as one card, any other bullet under it as before.
      if (labelled.length >= 2) return <View key={index} style={{ gap: 10 }}>
        <Grouped>{labelled.map((row, at) => <DayRow key={at} {...row} sources={sources} />)}</Grouped>
        {labelled.length < lines.length && bulletList(lines.filter((line) => !label.test(line)), "rest")}
      </View>;
      if (bullets) return bulletList(lines, index);
      return index === blocks.length - 1 && index > 0 && paragraph === caveat
        ? <Copy key={index} kind="small" tone="muted">{paragraph}</Copy>
        : <Copy key={index}>{lines.map((line, row) => <Text key={row}>{row ? "\n" : ""}{inline(line)}</Text>)}</Copy>;
    })}
  </View>;
}

/**
 * How a labelled line splits for its row: a count only when the line itself starts with a whole number and its noun
 * ("8 feeds, 420 mL…"), which then move to the right and leave the rest as the detail. Anything else is all detail.
 */
export function dayRowParts(name: RichLabel, body: string) {
  if (/^Nothing logged\.?$/.test(body)) return { empty: true, detail: body };
  const matched = tallied.has(name) ? tally.exec(body) : null;
  if (!matched || measure.test(matched[2])) return { empty: false, detail: body };
  const rest = matched[3];
  return { empty: false, count: matched[1], noun: matched[2], detail: rest && rest.charAt(0).toUpperCase() + rest.slice(1) };
}

/** One kind of the day: its glyph, its name, the line's words under it, and its count at the right. Read as one sentence. */
function DayRow({ name, body, sources }: { name: RichLabel; body: string; sources?: WebSource[] }) {
  const c = useColors(), open = useOpenLink(), { fontScale } = useWindowDimensions();
  const { empty, count, noun, detail } = dayRowParts(name, body);
  const parts = answerParts(body, sources, { allowBareLinks: false });
  const linked = parts.filter((part) => part.url);
  const words = detail ? answerParts(detail, sources, { allowBareLinks: false }).map((part, index) => part.url
    ? <Text key={index} accessibilityRole="link" onPress={() => open(part.url!)} style={{ color: c.accentText, fontFamily: fonts.semibold }}>{part.text}</Text>
    : part.text) : null;
  // At the larger sizes the count goes under the words, beside them, so neither is squeezed.
  const stacked = fontScale >= 1.5;
  const tile = empty ? c.soft : c.placeholder, ink = empty ? c.muted : c.placeholderInk;
  return <View accessible accessibilityRole="text" accessibilityLabel={`${name}: ${parts.map((part) => part.text).join("")}`}
    accessibilityActions={linked.map((part, index) => ({ name: `link${index}`, label: `Open reference ${part.text.replace(/[[\]]/g, "")}` }))}
    onAccessibilityAction={({ nativeEvent }) => {
      const part = linked[Number(nativeEvent.actionName.slice(4))];
      if (part) open(part.url!);
    }}
    style={{ minHeight: 68, paddingVertical: 14, paddingHorizontal: 16, flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", gap: 12, backgroundColor: c.surface }}>
    <View style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
      <View style={{ width: 40, height: 40, borderRadius: 14, backgroundColor: tile, alignItems: "center", justifyContent: "center" }}>
        <Icon name={labelIcon[name]} size={20} color={ink} />
      </View>
    </View>
    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
      <Text style={{ fontFamily: empty ? fonts.medium : fonts.semibold, fontSize: 17, lineHeight: 23, color: empty ? c.muted : c.text }}>{name}</Text>
      {!!words && <Copy kind="small" tone="muted">{words}</Copy>}
    </View>
    {(count || empty) && <View style={stacked ? { flexBasis: "100%", paddingStart: 56, flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: 6 }
      : { maxWidth: "38%", alignItems: "flex-end" }}>
      <Text style={{ fontFamily: empty ? fonts.medium : fonts.semibold, fontSize: 20, lineHeight: 26, fontVariant: ["tabular-nums"], color: empty ? c.muted : c.text }}>
        {empty ? "–" : count}
      </Text>
      {!!noun && <Text style={{ fontFamily: fonts.regular, fontSize: 14, lineHeight: 19, color: c.muted, textAlign: stacked ? "left" : "right" }}>{noun}</Text>}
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
