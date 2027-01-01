import { useEffect, useState } from "react";
import { Keyboard } from "react-native";
import { useNavigation } from "expo-router";
import { onceOnTop } from "./over-page";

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

/** False until the sheet has stopped moving, or a moment more if the transition doesn't say. Help opened over it by then keeps the keyboard down until it closes. */
export function useArrived() {
  const navigation = useNavigation(), [arrived, setArrived] = useState(false);
  useEffect(() => {
    let waiting = () => undefined as void;
    const arrive = () => { clearTimeout(timer); waiting(); waiting = onceOnTop(navigation as never, () => setArrived(true)); },
      timer = setTimeout(arrive, 1200), off = navigation.addListener("transitionEnd" as never, arrive);
    return () => { clearTimeout(timer); waiting(); off(); };
  }, []);
  return arrived;
}
