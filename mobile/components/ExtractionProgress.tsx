import { StyleSheet, View } from 'react-native';
import { Text, useColors } from './Themed';
import { fontSize, spacing } from '@/constants/Colors';

interface ExtractionProgressProps {
  progress: number; currentStep: string; message: string; elapsedTime: number;
  error?: string | null; terminalStatus?: 'failed' | 'cancelled' | 'expired' | null;
  connectionNotice?: string | null; isRetrying?: boolean; nextAttemptAt?: string | null;
  attemptCount?: number; maxAttempts?: number; isWebsite?: boolean;
  lowConfidence?: boolean; confidenceWarning?: string | null;
}

const STEP_COPY: Record<string, string> = {
  queued: 'Waiting to start. You can leave Håfa and check back later.',
  initializing: 'Starting your import.',
  detecting: 'Checking the link.',
  metadata: 'Reading the video details.',
  downloading: 'Reading the video.',
  transcribing: 'Listening for the recipe.',
  metadata_fallback: 'Reading the caption.',
  fetching: 'Reading the recipe page.',
  extracting: 'Putting the recipe together.',
  saving: 'Saving your recipe to your library.',
};

/** Plain-language import details: what happened and what to do next, without internal counters. */
export default function ExtractionProgress(props: ExtractionProgressProps) {
  const colors = useColors();
  const nextStep = props.error && props.terminalStatus !== 'cancelled' && props.terminalStatus !== 'expired'
    ? 'Try again, or paste the recipe text or scan photos instead.'
    : null;
  const activeStep = !props.error && !props.isRetrying && props.currentStep !== 'complete'
    ? STEP_COPY[props.currentStep] || 'Working on your recipe. You can leave Håfa and check back later.'
    : null;

  return <View style={[styles.details, { borderTopColor: colors.border }]}>
    {props.error && <Text style={[styles.copy, { color: colors.error }]}>{props.error}</Text>}
    {nextStep && <Text style={[styles.copy, { color: colors.textSecondary }]}>{nextStep}</Text>}
    {props.connectionNotice && <Text style={[styles.copy, { color: colors.textSecondary }]}>{props.connectionNotice}</Text>}
    {props.isRetrying && !props.error && <Text style={[styles.copy, { color: colors.textSecondary }]}>
      We’re trying again automatically. You don’t need to do anything.
    </Text>}
    {activeStep && <Text style={[styles.copy, { color: colors.textSecondary }]}>{activeStep}</Text>}
    {props.currentStep === 'complete' && props.lowConfidence && props.confidenceWarning &&
      <Text style={[styles.copy, { color: colors.textSecondary }]}>{props.confidenceWarning}</Text>}
  </View>;
}

const styles = StyleSheet.create({
  details: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: spacing.sm, gap: spacing.sm },
  copy: { fontSize: fontSize.sm, lineHeight: 20 },
});
