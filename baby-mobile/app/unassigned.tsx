import { isCaregiver } from "../lib/spaces";
import { router, useLocalSearchParams } from "expo-router";
import { View } from "react-native";
import { useBaby } from "@/lib/context";
import { unassignedCount, unassignedEntries, unassignedFilter, unassignedFilters } from "../lib/unassigned";
import { unassignedView } from "../lib/history";
import { useHistoryPage } from "../lib/use-history-page";
import { Button, Copy, Empty, FilterChips, Grouped, Loading, Notice, Screen, Section } from "@/components/ui";
import { RecordRow } from "@/components/record-row";
import { SyncStatus } from "@/components/sync-status";
import type { BabyRecord } from "../lib/models";

/**
 * No child assigned (#1207): older photos and care entries saved on no baby. Each opens its own editor, where a parent
 * chooses a baby in the same place and confirms. Read page by page from the server, past what the phone keeps; each page
 * is kept on the phone the same way Journal's are, so the editor opens it. Offline, it's what's on the phone, and says so.
 * An entry whose family this account has left is gone from here, and its link with it. The filter is in the link, so back
 * and reload keep it.
 */
export default function Unassigned() {
  const b = useBaby(), params = useLocalSearchParams<{ filter?: string }>(), filter = unassignedFilter(params.filter),
    bootstrap = b.state.bootstrap,
    { records, loading, historyError, refresh, more, retry, loadMore } = useHistoryPage(unassignedView, "", null);
  if (!bootstrap) return <Screen title="No child assigned" back><Loading /></Screen>;
  if (isCaregiver(bootstrap)) return <Screen title="No child assigned" back><Notice>Only a parent can assign these entries.</Notice></Screen>;
  const entries = unassignedEntries(bootstrap, records),
    open = (row: BabyRecord) => router.push({ pathname: "/edit", params: { id: row.id, kind: row.kind, assign: "1" } }),
    list = (title: string, rows: BabyRecord[]) => !!rows.length && <Section title={title}>
      <Grouped>{rows.map((row) => <RecordRow key={row.id} record={row} onPress={() => open(row)} />)}</Grouped>
    </Section>,
    photos = filter !== "care" ? entries.photos : [], care = filter !== "photos" ? entries.care : [];
  return <Screen title="No child assigned" back onRefresh={refresh}>
    <Copy tone="muted">Older photos and care entries saved before a baby was chosen. Open one, choose who it’s for, and save. It keeps who can see it.</Copy>
    <SyncStatus reserve snug="gap" />
    <FilterChips label="Show" value={filter} options={[...unassignedFilters]} onChange={(value) => router.setParams({ filter: value === "all" ? undefined : value })} />
    {!!historyError && <>
      <Notice error>{`${historyError} Only entries already on this phone are shown, so older ones may be missing.`}</Notice>
      <Button secondary title="Try loading again" busy={loading} onPress={retry} />
    </>}
    {!bootstrap.children.length ? <Empty title="No baby profile yet" body="Add a baby profile first. Then you can choose who each entry is for." />
      : loading && !unassignedCount(entries) ? <Loading label="Finding older entries…" />
      : !unassignedCount(entries) ? (more || historyError ? <Empty title="None found yet" body={historyError ? "Connect and try again to look through older entries." : "Load older entries to keep looking."} />
        : <Empty title="Every entry has a baby" body="Photos and logs without a baby show up here." />)
      : !photos.length && !care.length ? <Empty title={filter === "photos" ? "No photos here" : "No care entries here"} body="Choose All to see the rest." />
      : <View style={{ gap: 24 }}>{list("Photos", photos)}{list("Care", care)}</View>}
    {more && <Button secondary title="Load older entries" busy={loading} onPress={loadMore} />}
    {entries.maternal > 0 && <Notice>{`${entries.maternal === 1 ? "1 entry is" : `${entries.maternal} entries are`} about the pregnancy, like kicks, contractions, your own trackers or your visit papers. ${entries.maternal === 1 ? "It stays" : "They stay"} yours and aren’t listed here.`}</Notice>}
    {entries.restricted > 0 && <Notice>{`${entries.restricted === 1 ? "1 entry" : `${entries.restricted} entries`} can’t be given a baby from here: ${entries.restricted === 1 ? "it’s" : "they’re"} in a family you help in, or kept Just me with no baby there. Nothing is shared or copied into your family.`}</Notice>}
  </Screen>;
}
