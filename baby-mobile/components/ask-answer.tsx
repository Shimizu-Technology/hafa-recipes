import { Linking, Text, View } from "react-native";
import { answerParts, openableSources } from "@/lib/ask-sources";
import type { WebSource } from "@/lib/models";
import { Copy, Grouped, Row, fonts, useColors, useToast } from "./ui";

function useOpenLink() {
  const toast = useToast();
  return (url: string) => void Linking.openURL(url).catch(() => toast("This device couldn’t open that link."));
}

const caveat = "This only reflects what’s logged in the app.";
export const RICH_ANSWER_LABELS = ["Feeds", "Diapers", "Sleep", "Spit-up", "Pumping", "Growth", "Latest", "Next", "Logged"] as const;
const label = new RegExp(`^\\*\\*(${RICH_ANSWER_LABELS.join("|")})\\*\\*: `);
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
  return <View style={{ gap: 10 }}>
    {blocks.map(({ lines, bullets }, index) => {
      const paragraph = lines.join("\n");
      if (bullets) return <View key={index} style={{ gap: 4 }}>
        {lines.map((line, row) => <View key={row} style={{ flexDirection: "row", gap: 8, paddingStart: 4 }}>
          <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden><Copy>•</Copy></View>
          <View style={{ flex: 1 }}><Copy>{inline(line)}</Copy></View>
        </View>)}
      </View>;
      return index === blocks.length - 1 && index > 0 && paragraph === caveat
        ? <Copy key={index} kind="small" tone="muted">{paragraph}</Copy>
        : <Copy key={index}>{lines.map((line, row) => <Text key={row}>{row ? "\n" : ""}{inline(line)}</Text>)}</Copy>;
    })}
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
