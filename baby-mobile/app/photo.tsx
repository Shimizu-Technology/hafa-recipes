import { router, useLocalSearchParams } from "expo-router";
import type { Kind } from "@/lib/models";
import { entryRoute, sourceWords, type GallerySource } from "../lib/gallery";
import { PrivateAttachment } from "@/components/private-attachment";
import { Row, Screen } from "@/components/ui";

/** One item from Photos & papers, as its entry shows it, with the way to that entry. The API decides whether it opens. */
export default function Photo() {
  const { id, record, kind, source } = useLocalSearchParams<{ id?: string; record?: string; kind?: Kind; source?: GallerySource }>(),
    from = source && sourceWords[source];
  return <Screen title={from ?? "Photo"} back>
    {!!id && <PrivateAttachment id={id} />}
    {!!record && !!kind && <Row title="Go to the entry" detail={from ? `Saved in ${from}` : undefined} icon="document-text-outline"
      onPress={() => router.push(entryRoute({ id: record, kind }))} />}
  </Screen>;
}
