import { useRef, useState } from "react";
import { View } from "react-native";
import * as Crypto from "expo-crypto";
import { useBaby } from "@/lib/context";
import { messageFor, type BabyRecord, type RecordData } from "../lib/models";
import { familySpaces } from "../lib/spaces";
import { router } from "expo-router";
import { added, bagTitle, findBags, grouped, packedLine, removed, starterItems, toggled, type BagSection } from "../lib/hospital-bag";
import { Button, Card, Chips, Choice, Copy, Field, Icon, PressTarget, Screen, Section, tap, useColors, useToast } from "@/components/ui";
import { Sheet, SheetProblem } from "@/components/sheet";
import { SyncStatus } from "@/components/sync-status";
import { useExpectingVoice } from "../components/expecting-voice";
import { HeaderPill } from "../components/tab-stack";
import { bagAddLabel, bagIntro, bagSectionTitle } from "../lib/voice-words";
import { profileToday, timingChild } from "../lib/timing";

/**
 * Her hospital bag: a starter list she packs from, grouped the way a bag is packed. It's a checklist routine
 * underneath, so it's shared with the family like any list and Leon can tick things off from his phone.
 */
export default function HospitalBag() {
  const b = useBaby(), c = useColors(), toast = useToast(), [bag, ...also] = findBags(b.records),
    [editing, setEditing] = useState(false), [starting, setStarting] = useState(false),
    // Where Add something puts a line, and what she's typed for it.
    [adding, setAdding] = useState<BagSection | null>(null), [draft, setDraft] = useState(""), [problem, setProblem] = useState(""), [busy, setBusy] = useState(false),
    /** Set while a line is on its way, so a double tap or Return then Add can't add it twice. */
    sending = useRef(false);
  const shared = familySpaces(b.state.bootstrap).length > 0, latest = useRef(b);
  // The bag is hers: on her partner's phone "For you" is his and she's by name, until the baby is born.
  const child = timingChild(b.state, profileToday(new Date(), b.state.bootstrap?.profile?.timezone)), heard = useExpectingVoice(child),
    voice = child && !child.birth_date ? heard : "mine";
  latest.current = b;
  async function keep(record: BabyRecord, data: RecordData) {
    const now = latest.current;
    await now.queue({ id: Crypto.randomUUID(), generation: now.state.bootstrap!.generation, type: "save",
      record: { ...record, data }, files: [] });
  }
  // What went wrong is said in a toast, so nothing in the list moves for it (UI-07).
  async function save(record: BabyRecord, data: RecordData) {
    try { await keep(record, data); } catch (failure) { toast(messageFor(failure)); }
  }
  async function start() {
    if (starting) return;
    setStarting(true);
    try {
      await b.queue({ id: Crypto.randomUUID(), generation: b.state.bootstrap!.generation, type: "save", files: [],
        record: { id: Crypto.randomUUID(), kind: "routine", title: bagTitle, body: "", child_id: null, occurred_at: new Date().toISOString(),
          data: { routine_type: "checklist", items: starterItems(), enabled: false, repeat: "none" } } });
      tap("success");
    } catch (failure) { toast(messageFor(failure)); }
    finally { setStarting(false); }
  }
  /** The sheet closes once the line is kept; if it can't be, what she typed stays and the sheet says why. */
  async function add(record: BabyRecord, section: BagSection) {
    const label = draft.trim();
    if (!label || sending.current) return;
    sending.current = true;
    setBusy(true); setProblem("");
    try {
      await keep(record, added(record, section, label, Crypto.randomUUID()));
      setAdding(null); setDraft("");
    } catch (failure) { setProblem(messageFor(failure)); }
    finally { sending.current = false; setBusy(false); }
  }
  function remove(record: BabyRecord, id: string, label: string) {
    const before = record.data;
    void save(record, removed(record, id));
    toast(`Removed ${label}`, { label: "Undo", onPress: () => {
      // That same list as it is now (not whichever is newest), with that one line back where it was.
      const now = latest.current.records.find((row) => row.id === record.id) ?? record;
      if (now.data.items?.some((item) => item.id === id)) return;
      const at = before.items?.findIndex((item) => item.id === id) ?? -1, item = before.items?.[at];
      if (!item) return;
      const items = [...(now.data.items ?? [])];
      items.splice(Math.min(at, items.length), 0, item);
      void save(now, { ...now.data, items });
    } });
  }
  const sections = bag ? grouped(bag) : [], addable = sections.filter((section) => "add" in section),
    into = addable.find((section) => section.id === adding);
  return <Screen title={bagTitle} back subtitle={bag ? `${packedLine(bag)}${shared ? " · shared with your family" : ""}` : undefined} numericSubtitle
    action={bag && <HeaderPill title={editing ? "Done" : "Edit"} onPress={() => setEditing(!editing)} />}
    // In Edit, one way to add, docked at the bottom: no field opens in every section and pushes the rest down. Its words
    // stop growing at 1.6×, so at the largest text it stays one line and leaves the list room above it.
    footerBelow
    footer={bag && editing && addable.length ? <Button size="lg" icon="add" title="Add something" maxFontSizeMultiplier={1.6} onPress={() => { setDraft(""); setProblem(""); setAdding(addable[0].id as BagSection); }} /> : undefined}>
    {!bag ? <Card tone="hero" style={{ gap: 12 }}>
      <Copy kind="heading">A list to pack from</Copy>
      <Copy tone="muted">{bagIntro(voice)}</Copy>
      <Copy kind="small" tone="muted">Many hospitals give pads, diapers and gowns. Their own list, if they gave you one, wins.</Copy>
      <Button title="Start my hospital bag" icon="bag-handle-outline" busy={starting} onPress={() => void start()} />
    </Card> : sections.map((section) => <Section key={section.id} title={bagSectionTitle(section.id, section.title, voice)}>
      {/* In Edit, the whole line removes it, drawn as a tick line is, so no row changes height between the two. */}
      {section.items.map((item) => editing ? <PressTarget key={item.id} accessibilityRole="button" accessibilityLabel={`Remove ${item.label}`} onPress={() => remove(bag, item.id, item.label)}
        style={{ paddingVertical: 13, minHeight: 50, flexDirection: "row", gap: 12, alignItems: "flex-start" }}>
        <Icon name="remove-circle-outline" color={c.muted} />
        {/* The room a tick line's box takes, so a long word is as big here as there. */}
        <View style={{ flex: 1, gap: 3 }}><Copy inside={34}>{item.label}</Copy></View>
      </PressTarget> : <Choice key={item.id} label={item.label} selected={item.done} onPress={() => void save(bag, toggled(bag, item.id))} />)}
      {!section.items.length && <Copy kind="small" tone="muted">{editing ? "Nothing here yet. Use Add something below." : "Nothing here. Tap Edit to add something."}</Copy>}
    </Section>)}
    {/* Closed only once nothing is on its way, read from the ref, so Cancel tapped with Add in the same moment can't close it. */}
    {!!bag && <Sheet visible={editing && !!into} title="Add something" busy={busy} onClose={() => { if (!sending.current) setAdding(null); }}>
      {addable.length > 1 && <Chips label="Where" disabled={busy} value={adding ?? ""} onChange={(id) => setAdding(id as BagSection)}
        options={addable.map((section) => ({ label: bagSectionTitle(section.id, section.title, voice), value: section.id }))} />}
      {!!into && "add" in into && <Field label={bagAddLabel(into.id, into.add, voice)} disabled={busy} maxLength={500} value={draft} onChange={setDraft} returnKeyType="done"
        onSubmit={() => void add(bag, into.id as BagSection)} />}
      <Button title="Add" busy={busy} disabled={!draft.trim()} onPress={() => into && void add(bag, into.id as BagSection)} />
      <SheetProblem>{problem}</SheetProblem>
      <Button variant="ghost" title="Cancel" disabled={busy} onPress={() => { if (!sending.current) setAdding(null); }} />
    </Sheet>}
    {/* A list she made herself, or a second phone's bag: shown as it is, never hidden behind the newest. */}
    {also.map((other) => <Section key={other.id} title={other.title || "Another list"}>
      <Copy kind="small" tone="muted">{`Another list for the bag · ${packedLine(other)}`}</Copy>
      {(other.data.items ?? []).map((item) => <Choice key={item.id} label={item.label} selected={item.done} onPress={() => void save(other, toggled(other, item.id))} />)}
      <Button variant="ghost" title="Open this list" onPress={() => router.push({ pathname: "/record/[id]", params: { id: other.id } })} />
    </Section>)}
    {bag && <Copy kind="small" tone="muted">{shared
      ? "Everyone in your family sees this list and can tick things off."
      : "Only you see this list. If you invite family, it’s shared with them."}</Copy>}
    <SyncStatus />
  </Screen>;
}
