import { useEffect, useState } from "react";
import { Keyboard } from "react-native";
import { useNavigation } from "expo-router";

/**
 * Lets the keyboard finish going before the sheet does. The page underneath heard the keyboard come up, and if it
 * gets focus back before hearing it go, it makes room for a keyboard that isn't there and the page moves.
 */
export function keyboardGone() {
  if (!Keyboard.isVisible()) return Promise.resolve();
  return new Promise<void>((done) => {
    const finish = () => { hidden.remove(); clearTimeout(timer); done(); },
      hidden = Keyboard.addListener("keyboardDidHide", finish), timer = setTimeout(finish, 600);
    Keyboard.dismiss();
  });
}

/** False until the sheet has stopped moving, or a moment more if the transition doesn't say. */
export function useArrived() {
  const navigation = useNavigation(), [arrived, setArrived] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setArrived(true), 1200);
    const off = navigation.addListener("transitionEnd" as never, () => { clearTimeout(timer); setArrived(true); });
    return () => { clearTimeout(timer); off(); };
  }, []);
  return arrived;
}
