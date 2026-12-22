import { Linking, Text, View } from "react-native";
import { answerParts, openableSources } from "@/lib/ask-sources";
import type { WebSource } from "@/lib/models";
import { Copy, Grouped, Row, fonts, useColors, useToast } from "./ui";

function useOpenLink() {
  const toast = useToast();
  return (url: string) => void Linking.openURL(url).catch(() => toast("This device couldn’t open that link."));
}

const caveat = /^This only reflects what[’']s logged in the app\.$/;
const bullet = /^- (?=\S)/;
const label = /^\*\*(Feeds|Diapers|Sleep|Spit-up|Latest|Pumping|Growth|Notes|Next|Logged)\*\*: (?=\S)/i;
const unformattedLabel = /^[^.!?;:\n]+?(?:(?<!\d):(?!\/)|:(?![/\d])|\s+[-–—](?:\s+|$))/;
const unsupported = /^[-–—>*+#•]|^[0-9]+[.)]\s|[|`<>*_]|!?\[[^\]\n]*\]\(|https?:\/\//i;

function answerBlocks(text: string) {
  const blocks: { lines: string[]; bullets: boolean }[] = [];
  let current: typeof blocks[number] | undefined;
  for (const line of text.split("\n")) {
    if (!line) {
      current = undefined;
      continue;
    }
    const bullets = bullet.test(line);
    const words = bullets ? line.slice(2) : line;
    if (line !== line.trim() || /[\u200b-\u200d\u2060\ufeff]/.test(line)
      || unsupported.test(words.replace(label, "")) || (!label.test(words) && unformattedLabel.test(words))) return null;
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
  const links = (line: string) => answerParts(line, sources).map((part, index) => part.url
    ? <Text key={index} accessibilityRole="link" onPress={() => open(part.url!)} style={{ color: c.accentText, fontFamily: fonts.semibold }}>{part.text}</Text>
    : part.text);
  const inline = (line: string) => {
    const matched = label.exec(line);
    return matched ? <><Text style={{ fontFamily: fonts.semibold }}>{matched[1]}</Text>{links(`: ${line.slice(matched[0].length)}`)}</> : links(line);
  };
  const blocks = richText ? answerBlocks(richText) : null;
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
      return index === blocks.length - 1 && index > 0 && caveat.test(paragraph)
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
