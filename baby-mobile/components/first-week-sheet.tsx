import { useRef, useState } from "react";
import { router } from "expo-router";
import * as Crypto from "expo-crypto";
import { useBaby } from "@/lib/context";
import { messageFor } from "@/lib/models";
import { addMutation, pendingRecords } from "@/lib/outbox";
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
    [child, setChild] = useState(babies.some((one) => one.id === initial) ? initial! : !initial && babies.length === 1 ? babies[0].id : ""),
    [drafts, setDrafts] = useState<Record<string, { items: WeekItem[]; line: string }>>({}),
    [busy, setBusy] = useState(false), [problem, setProblem] = useState(""), sending = useRef(false);
  const target = child ? weekTarget(b.state.bootstrap, child) : null, existing = child ? findFirstWeek(b.records, child) : undefined,
    key = JSON.stringify([child, target?.space_id, target?.generation]),
    { items, line } = drafts[key] ?? { items: starterItems(), line: "" },
    kept = keptItems(items), count = kept.length + Number(!!line.trim());
  function update(change: (current: WeekItem[]) => Partial<{ items: WeekItem[]; line: string }>) {
    setDrafts(all => {
      const draft = all[key] ?? { items, line };
      return { ...all, [key]: { ...draft, ...change(draft.items) } };
    });
  }
  const own = (label: string) => ({ id: weekItemId(`own:${Crypto.randomUUID()}`), label, done: false });
  function add() {
    const label = line.trim();
    if (!label) return;
    const added = own(label);
    update(current => ({ items: [...keptItems(current), added], line: "" }));
  }
  async function save() {
    if (!target || !count || count > 200 || sending.current) return;
    sending.current = true;
    setBusy(true); setProblem("");
    try {
      const now = b.latest(), fresh = weekTarget(now.bootstrap, target.child.id, target);
      if (!fresh) { setProblem("Who this is for or who can see it just changed. Check the sheet again before you add it."); return; }
      const already = findFirstWeek(pendingRecords(now), fresh.child.id);
      if (already) { onClose(); toast("This baby already has a First week list."); return; }
      const record = weekRecord(fresh, line.trim() ? [...kept, own(line.trim())] : kept, Crypto.randomUUID(), new Date()), id = Crypto.randomUUID();
      let duplicate = false;
      await b.commit(state => {
        if (!weekTarget(state.bootstrap, fresh.child.id, fresh)) throw Error("Check who can see this list before saving again.");
        if (findFirstWeek(pendingRecords(state), fresh.child.id)) { duplicate = true; return state; }
        const next = addMutation(state, { id, generation: fresh.generation, ...(fresh.space_id ? { space_id: fresh.space_id } : {}), type: "save", record, files: [] });
        if (!next.outbox.some(m => m.id === id)) throw Error("This list couldn’t be saved for that baby. Check your family in Settings.");
        return next;
      });
      if (duplicate) { onClose(); toast("This baby already has a First week list."); return; }
      void b.sync();
      tap("success");
      onClose();
    } catch (failure) { setProblem(messageFor(failure)); }
    finally { sending.current = false; setBusy(false); }
  }
  const close = () => { if (!sending.current) onClose(); };
  return <Sheet visible title="First week list" busy={busy} onClose={close}>
    <Copy tone="muted">A short list for the days after coming home. Change or add lines before you save, and clear one to leave it out. Nothing is scheduled or reminded.</Copy>
    {(babies.length > 1 || !target) && <Chips label="Which baby" disabled={busy} value={child} onChange={(id) => { setChild(id); setProblem(""); }}
      options={babies.map((one) => ({ label: babyLabel(one, b.state.bootstrap), value: one.id }))} />}
    {!child ? <Copy kind="small" tone="muted">Choose which baby this list is for.</Copy>
      : existing ? <>
        <Copy kind="small" tone="muted">This baby already has a First week list.</Copy>
        <Button title="Open it" onPress={() => { onClose(); router.push({ pathname: "/record/[id]", params: { id: existing.id } }); }} />
      </> : target && <>
        <Copy kind="heading">{forLine(target.child, b.state.bootstrap)}</Copy>
        <Copy kind="small" tone="muted">{audienceLine(b.state.bootstrap, target.child)}</Copy>
        {items.map((item, at) => <Field key={item.id} label={`Line ${at + 1}`} disabled={busy} maxLength={500} value={item.label} clearable
          onChange={(label) => update(current => ({ items: current.map(one => one.id === item.id ? { ...one, label } : one) }))} />)}
        <Field label="Add your own line" disabled={busy} maxLength={500} value={line} onChange={line => update(() => ({ line }))} returnKeyType="done" onSubmit={add} />
        <Button secondary title="Add line" disabled={busy || !line.trim() || count > 200} onPress={add} />
        <Button title={count > 200 ? "Keep up to 200 lines" : count ? `Add list with ${count} ${count === 1 ? "line" : "lines"}` : "Add at least one line"} busy={busy}
          disabled={!count || count > 200} onPress={() => void save()} />
      </>}
    <SheetProblem>{problem}</SheetProblem>
    <Button variant="ghost" title="Cancel" disabled={busy} onPress={close} />
  </Sheet>;
}
