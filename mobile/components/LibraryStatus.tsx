import { useAuth } from '@clerk/expo';
import { useRouter } from 'expo-router';
import { Chip, ChipRow } from '@/components/chrome/Chips';
import { useExtractionJobs } from '@/hooks/useRecipes';
import { useImportInbox } from '@/hooks/useImportInbox';

/**
 * Library status chips under the search row, only while something needs attention: recipes to check,
 * imports, or no connection. With nothing to say there is no row at all.
 */
export function LibraryStatus({ needsCheck, anyToCheck, checking, onNeedsCheck, active, offline }: {
  /** How many need a check, or undefined while more pages are still on the server. */
  needsCheck: number | undefined;
  /** At least one of the recipes loaded so far needs a check. */
  anyToCheck: boolean;
  checking: boolean;
  onNeedsCheck: () => void;
  active: boolean;
  offline: { count: number; failed: boolean; disconnected: boolean };
}) {
  const router = useRouter();
  // Import lists what's unfinished under the ways to add a recipe, below the first screen on a small phone. From here it comes first.
  const openImports = () => router.push({ pathname: '/', params: { show: 'imports' } });
  const { isSignedIn } = useAuth();
  const jobs = useExtractionJobs('extract', active && Boolean(isSignedIn));
  const inbox = useImportInbox();
  const needsAttention = Boolean(isSignedIn) && (jobs.data?.some(job => ['failed', 'expired'].includes(job.status) && !job.recipe_id) || inbox.entries.some(entry => entry.state === 'error'));
  const needsReview = Boolean(isSignedIn) && inbox.entries.some(entry => entry.state === 'waiting');
  const importing = Boolean(isSignedIn) && (jobs.data?.some(job => ['queued', 'claimed', 'processing'].includes(job.status)) || inbox.entries.some(entry => ['ready', 'submitting'].includes(entry.state)));
  const importCount = (jobs.data?.filter(job => ['queued', 'claimed', 'processing'].includes(job.status)).length ?? 0)
    + inbox.entries.filter(entry => ['ready', 'submitting'].includes(entry.state)).length;
  const toCheck = checking || anyToCheck;
  const showOffline = Boolean(isSignedIn) && offline.disconnected && offline.count > 0;
  const showOfflineFailed = Boolean(isSignedIn) && offline.failed;
  if (!toCheck && !needsAttention && !needsReview && !importing && !showOffline && !showOfflineFailed) return null;
  return <ChipRow accessibilityLabel="Library status">
    {showOffline && <Chip label={`Opens offline · ${offline.count}`} icon="arrow-down-circle-outline" onPress={() => router.push('/offline-recipes')} accessibilityLabel={`${offline.count} ${offline.count === 1 ? 'recipe opens' : 'recipes open'} without a connection, view offline recipes`} />}
    {toCheck && <Chip label={needsCheck ? `Needs a check · ${needsCheck}` : 'Needs a check'} selected={checking} onPress={onNeedsCheck} icon="alert-circle-outline" />}
    {needsAttention && <Chip label="Imports need attention" tone="alert" icon="warning-outline" onPress={openImports} accessibilityLabel="Imports need attention, view options" />}
    {!needsAttention && needsReview && <Chip label="Ready to review" icon="checkmark-circle-outline" onPress={openImports} accessibilityLabel="Import ready to review, view options" />}
    {!needsAttention && !needsReview && importing && <Chip label={importCount > 1 ? `Importing · ${importCount}` : 'Importing'} icon="cloud-download-outline" onPress={openImports} accessibilityLabel="Import in progress, view progress" />}
    {showOfflineFailed && <Chip label="Offline unavailable" tone="alert" icon="cloud-offline-outline" onPress={() => router.push('/offline-recipes')} accessibilityLabel="Offline recipes unavailable, view offline recipes" />}
  </ChipRow>;
}
