import { useEffect, useRef, useState } from 'react';
import { Alert } from 'react-native';
import { useNavigation } from 'expo-router';
import { usePreventRemove } from 'expo-router/react-navigation';

/** Asks before leaving with changes that aren't saved anywhere, as the private draft does for a new recipe. */
export function useKeepEdits(changed: boolean) {
  const navigation = useNavigation();
  const [leaving, setLeaving] = useState(false);
  const waiting = useRef<Array<() => void>>([]);
  const left = useRef(leaving);
  left.current = leaving;
  useEffect(() => { if (leaving) waiting.current.splice(0).forEach(resolve => resolve()); }, [leaving]);
  /** Resolves once leaving is allowed: after a save, or when the changes are discarded. */
  const allowLeave = () => left.current ? Promise.resolve() : new Promise<void>(resolve => { waiting.current.push(resolve); setLeaving(true); });
  usePreventRemove(changed && !leaving, ({ data }) => {
    Alert.alert('Discard your changes?', 'This recipe has edits you haven’t saved.', [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Discard changes', style: 'destructive', onPress: () => { void allowLeave().then(() => navigation.dispatch(data.action)); } },
    ]);
  });
  return { allowLeave };
}
