import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, View } from "react-native";
import * as Crypto from "expo-crypto";
import { router } from "expo-router";
import { useBaby } from "@/lib/context";
import type { Child } from "../lib/models";
import { callLines, callSheetLines, contactsOn, deliveryLine, deliveryMatters, savedPeople } from "../lib/contacts";
import { defaultRecipients, memberName, newsAvailable, queueNews, recipientWords, tellable, withoutNews } from "../lib/family-news";
import type { FamilyMember } from "../lib/family";
import { familySpaces, isCaregiver } from "../lib/spaces";
import { findBag, packedLine } from "../lib/hospital-bag";
import { laborView, whenToCall } from "../lib/labor";
import { deliveryRowTitle } from "../lib/voice-words";
import { ExpectingAsk } from "./expecting-ask";
import { undoShown } from "../lib/running-feed";
import { CallContact } from "@/components/call-contact";
import { MedicalSource } from "./medical-source";
import { Button, Choice, Copy, QuietRow, Row, Section, tap, useToast } from "./ui";
import { Sheet, SheetProblem } from "./sheet";

/** This baby's family as it is now, read once for the screen: `members` is null until it's read, `unread` when it can't be. */
export function useLaborFamily(child: Child | null) {
  const b = useBaby(), bootstrap = b.state.bootstrap,
    family = child ? familySpaces(bootstrap).find((space) => space.id === child.space_id) : undefined,
    canTell = !!child && !!family && newsAvailable(bootstrap, family.id) && !child.birth_date;
  const [members, setMembers] = useState<FamilyMember[] | null>(null), [unread, setUnread] = useState(false);
  useEffect(() => {
    if (!canTell) return;
    let alive = true;
    b.api.familyMembers(family!.id).then(({ items }) => { if (alive) setMembers(items); }).catch(() => { if (alive) setUnread(true); });
    return () => { alive = false; };
  }, [canTell, family?.id]);
  return { family, canTell, members, unread, ...laborView(child, b.owner, bootstrap?.people, { inFamily: !!family, members }) };
}
export type LaborFamily = ReturnType<typeof useLaborFamily>;

/**
 * Labor in one place, under the timer: tell Leon in one tap, when to call (her provider's word first), her doctor's
 * number, and the bag. Nothing here reads the timer: when her own rule is met, the banner on the timer says so (#979).
 *
 * On Leon's phone it's a support view: when to call reads about Kami by name, and Kami isn't ticked for the news.
 * Whose labor it is is the family's word (`expecting_member`). Until it's said, this asks once, the words are
 * everyday ones and nobody is ticked; and nobody is ever left out of the list.
 */
export function LaborCard({ child, today, running, week, family: known }: { child: Child | null; today: Date; running: boolean; week?: number; family: LaborFamily }) {
  const b = useBaby(), toast = useToast(), bootstrap = b.state.bootstrap, bag = findBag(b.records),
    { family, canTell, unread, who, voice } = known, members = known.members ? tellable(known.members, b.owner) : null,
    // Someone else is expecting: with no signal, "your partner" would mean her, so it isn't offered.
    maybeHers = !!who.id && who.id !== b.owner;
  const [choosing, setChoosing] = useState(false), [picked, setPicked] = useState<string[]>([]), [told, setTold] = useState(""), sending = useRef(false),
    // While the news is being kept, and what went wrong if it couldn't be, for the sheet's Tell.
    [busy, setBusy] = useState(false), [problem, setProblem] = useState("");
  const partners = members ? defaultRecipients(members, b.owner, who.id) : [], others = (members ?? []).filter((member) => !partners.includes(member.app_user_id));
  /** No list means no signal: "the other parents" are looked up as it goes. It waits out Undo first, so Undo really takes it back. */
  async function tell(to: string[] | "parents", fromSheet = false) {
    if (!child || !to.length || sending.current) return;
    sending.current = true;
    setBusy(true); setProblem("");
    const id = Crypto.randomUUID(), who = to === "parents" ? "Your partner" : recipientWords(members ?? [], to),
      // Only the partner button says "Told …": telling Grandma mustn't relabel the button that tells Leon.
      partner = to === "parents" || to === partners;
    try {
      // As long as Undo is really on screen, however long that is for her (VoiceOver keeps it up longer). One moment
      // for both, so the news always leaves after Undo has gone.
      const until = Date.now() + undoShown(await AccessibilityInfo.isScreenReaderEnabled().catch(() => false));
      await b.commit((s) => queueNews(s, { id, news: "labor", child_id: child.id, to: to === "parents" ? [] : to, ...(to === "parents" ? { parents: true } : {}),
        queued_at: new Date().toISOString(), hold_until: new Date(until + 500).toISOString(),
        names: Object.fromEntries((members ?? []).map((member) => [member.app_user_id, memberName(member)])) }));
      tap("success");
      if (partner) setTold(who);
      setChoosing(false); setPicked([]);
      toast(to === "parents" ? `${who} will be told once you’re back online.` : `Telling ${who}.`,
        { label: "Undo", until, onPress: () => void b.commit((s) => withoutNews(s, id)).then(() => { if (partner) setTold(""); }) });
    } catch {
      // From the sheet, it stays open with who she ticked and says why under Tell; from the page, a toast.
      if (fromSheet) setProblem("That couldn’t be kept on this phone. Try again.");
      else toast("That couldn’t be kept on this phone. Try again.");
    }
    finally { sending.current = false; setBusy(false); }
  }
  // Where she plans to deliver is on the call sheet above, with what they'll ask. Since #905 everyone she chose to call is.
  const people = savedPeople(bootstrap), lines = people ? [] : callLines(bootstrap, today).filter((line) => line.key === "doctor");
  return <Section title="When it’s time">
    {canTell && who.ask && !!known.members && <ExpectingAsk child={child!} members={known.members} />}
    {/* No signal: "your partner" on her phone. On his, the family can't be read to know who else there is. */}
    {canTell && !members && unread && !maybeHers && <Button title={told ? "Told your partner. Tell again" : "Tell your partner"} icon="notifications-outline"
      onPress={() => void tell("parents")} />}
    {canTell && !members && unread && <Copy kind="small" tone="muted">{maybeHers ? "No signal right now. Try again once you’re back online." : "No signal right now. They’ll be told once you’re back online."}</Copy>}
    {canTell && members && (partners.length ? <Button title={told ? `Told ${told}. Tell again` : `Tell ${recipientWords(members, partners)}`} icon="notifications-outline"
      onPress={() => void tell(partners)} /> : !others.length ? null : <Button secondary title="Tell your family" icon="notifications-outline" onPress={() => { setProblem(""); setChoosing(true); }} />)}
    {canTell && members && others.length > 0 && partners.length > 0 && <Button variant="ghost" title="Tell someone else too" onPress={() => { setProblem(""); setChoosing(true); }} />}
    {/* Who else, over the page: the timer and the lines under it never move for the list (UI-07). */}
    {/* Closed only once nothing is on its way, read from the ref, so Cancel tapped with Tell in the same moment can't close it.
        Who she ticked can't change mid-send, so a failed send keeps exactly who it was for. */}
    <Sheet visible={!!canTell && !!members && others.length > 0 && choosing} title="Who should know?" busy={busy} onClose={() => { if (!sending.current) { setChoosing(false); setPicked([]); } }}>
      <View style={{ gap: 4 }}>
        {others.map((member) => <Choice key={member.app_user_id} label={memberName(member)} disabled={busy} selected={picked.includes(member.app_user_id)}
          onPress={() => setPicked((all) => all.includes(member.app_user_id) ? all.filter((one) => one !== member.app_user_id) : [...all, member.app_user_id])} />)}
      </View>
      <Button title={picked.length ? `Tell ${recipientWords(others, picked)}` : "Choose who to tell"} busy={busy} disabled={!picked.length} onPress={() => void tell(picked, true)} />
      <SheetProblem>{problem}</SheetProblem>
      <Button variant="ghost" title="Cancel" disabled={busy} onPress={() => { if (!sending.current) { setChoosing(false); setPicked([]); } }} />
    </Sheet>
    {canTell && (!maybeHers || !!members?.length) && <Copy kind="small" tone="muted">They see it in Håfa Baby, and get a notification if they’ve turned them on. Nothing is sent outside your family.</Copy>}
    {/* Mid-contraction these rest rather than go, so Start and Stop never move what's under them. */}
    {!canTell && !!child && !child.birth_date && !family && !isCaregiver(bootstrap) && <QuietRow title="Invite your partner to tell them from here"
      detail="Settings, then Family" disabled={running} onPress={() => router.push("/family")} />}
    <View style={{ gap: 2 }}>
      <Copy kind="label">When to call</Copy>
      {whenToCall(week, voice).map((line) => <View key={line.text} style={{ gap: 0 }}>
        <Copy kind="small">{line.text}</Copy>
        <MedicalSource source={line.source.name} url={line.source.url} />
      </View>)}
    </View>
    {lines.map((line) => <CallContact key={line.key} line={line} />)}
    {!people && !deliveryLine(bootstrap) && contactsOn(bootstrap) && deliveryMatters(bootstrap, today) &&
      <QuietRow title={deliveryRowTitle(voice)} disabled={running} onPress={() => router.push("/people")} />}
    {!!people && !callSheetLines(bootstrap, today).length && deliveryMatters(bootstrap, today) &&
      <QuietRow title="Choose who to call from here" detail="In People to call" disabled={running} onPress={() => router.push("/people")} />}
    <Row title="Hospital bag" numericDetail detail={bag ? packedLine(bag) : "A starter list to pack from"} icon="bag-handle-outline"
      onPress={() => router.push("/hospital-bag")} />
  </Section>;
}
