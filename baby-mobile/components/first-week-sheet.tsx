import { useRef, useState } from "react";
import { router } from "expo-router";
import * as Crypto from "expo-crypto";
import { useBaby } from "@/lib/context";
import { messageFor } from "@/lib/models";
import { pendingRecords } from "@/lib/outbox";
import { babyLabel } from "@/lib/spaces";
import { Button, Chips, Copy, Field, tap, useToast } from "@/components/ui";
import { Sheet, SheetProblem } from "@/components/sheet";
import { audienceLine, findFirstWeek, forLine, keptItems, startableBabies, starterItems, weekItemId, weekRecord, weekTarget, type WeekItem } from "../lib/first-week";

/**
 * Preview of the First week list before anything is saved: who it's for, who sees it, and every line, each one changeable.
 * Saving checks again that the baby and the place it goes are the ones shown, and that no list for that baby is already
 * here (queued offline included), so it never makes a second one or one for another baby.
 */
export function FirstWeekSheet({ child: initial, onClose }: { child?: string | null; onClose: () => void }) {
  const b = useBaby(), toast = useToast(), babies = startableBabies(b.state.bootstrap),
    [child, setChild] = useState(babies.some((one) => one.id === initial) ? initial! : babies.length === 1 ? babies[0].id : ""),
    [items, setItems] = useState<WeekItem[]>(starterItems), [line, setLine] = useState(""),
    [busy, setBusy] = useState(false), [problem, setProblem] = useState(""), sending = useRef(false);
  const target = child ? weekTarget(b.state.bootstrap, child) : null, existing = child ? findFirstWeek(b.records, child) : undefined,
    kept = keptItems(items);
  function add() {
    const label = line.trim();
    if (!label) return;
    setItems((now) => [...now, { id: weekItemId(`own:${Crypto.randomUUID()}`), label, done: false }]);
    setLine("");
  }
  async function save() {
    if (!target || sending.current) return;
    sending.current = true;
    setBusy(true); setProblem("");
    try {
      const now = b.latest(), fresh = weekTarget(now.bootstrap, target.child.id, target);
      if (!fresh) { setProblem("Who this is for or who can see it just changed. Check the sheet again before you add it."); return; }
      const already = findFirstWeek(pendingRecords(now), fresh.child.id);
      if (already) { onClose(); toast("This baby already has a First week list."); return; }
      const record = weekRecord(fresh, items, Crypto.randomUUID(), new Date()), id = Crypto.randomUUID();
      await b.queue({ id, generation: fresh.generation, ...(fresh.space_id ? { space_id: fresh.space_id } : {}), type: "save", record, files: [] });
      // Queueing refuses a place this phone no longer holds without a word, so look for it before saying it's kept.
      if (!b.latest().outbox.some((m) => m.id === id)) { setProblem("This list couldn’t be saved for that baby. Check your family in Settings."); return; }
      tap("success");
      onClose();
    } catch (failure) { setProblem(messageFor(failure)); }
    finally { sending.current = false; setBusy(false); }
  }
  const close = () => { if (!sending.current) onClose(); };
  return <Sheet visible title="First week list" busy={busy} onClose={close}>
    <Copy tone="muted">A short list for the days after coming home. Change or add lines before you save, and clear one to leave it out. Nothing is scheduled or reminded.</Copy>
    {babies.length > 1 && <Chips label="Which baby" disabled={busy} value={child} onChange={(id) => { setChild(id); setProblem(""); }}
      options={babies.map((one) => ({ label: babyLabel(one, b.state.bootstrap), value: one.id }))} />}
    {!child ? <Copy kind="small" tone="muted">Choose which baby this list is for.</Copy>
      : existing ? <>
        <Copy kind="small" tone="muted">This baby already has a First week list.</Copy>
        <Button title="Open it" onPress={() => { onClose(); router.push({ pathname: "/record/[id]", params: { id: existing.id } }); }} />
      </> : target && <>
        <Copy kind="heading">{forLine(target.child, b.state.bootstrap)}</Copy>
        <Copy kind="small" tone="muted">{audienceLine(b.state.bootstrap, target.child)}</Copy>
        {items.map((item, at) => <Field key={item.id} label={`Line ${at + 1}`} disabled={busy} maxLength={500} value={item.label} clearable
          onChange={(label) => setItems((now) => now.map((one) => (one.id === item.id ? { ...one, label } : one)))} />)}
        <Field label="Add your own line" disabled={busy} maxLength={500} value={line} onChange={setLine} returnKeyType="done" onSubmit={add} />
        <Button secondary title="Add line" disabled={busy || !line.trim()} onPress={add} />
        <Button title={kept.length ? `Add list with ${kept.length} ${kept.length === 1 ? "line" : "lines"}` : "Add at least one line"} busy={busy}
          disabled={!kept.length} onPress={() => void save()} />
      </>}
    <SheetProblem>{problem}</SheetProblem>
    <Button variant="ghost" title="Cancel" disabled={busy} onPress={close} />
  </Sheet>;
}
