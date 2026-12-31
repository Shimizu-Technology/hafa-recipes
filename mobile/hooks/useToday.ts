import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

/** Today's date. It moves on at midnight, and when someone comes back to the app on another day. */
export function useToday(): Date {
  const [today, setToday] = useState(() => new Date());
  useEffect(() => {
    const check = () => setToday((previous) => (previous.toDateString() === new Date().toDateString() ? previous : new Date()));
    const midnight = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1).getTime();
    const timer = setTimeout(check, Math.max(0, midnight - Date.now()) + 1000);
    const subscription = AppState.addEventListener('change', (state) => { if (state === 'active') check(); });
    return () => { clearTimeout(timer); subscription.remove(); };
  }, [today]);
  return today;
}
