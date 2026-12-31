import { cloneElement, useEffect, useRef, useState, type ReactElement } from "react";
import { Platform, type AccessibilityActionEvent, type PressableProps } from "react-native";
import { Link, router, type Href } from "expo-router";
import { requireOptionalNativeModule } from "expo";
import type { SFSymbol } from "sf-symbols-typescript";
import { useScreenReader } from "../lib/use-screen-reader";
import { ActionSheet, type MenuAction } from "./detail-chrome";
import { tap, type IconName } from "./ui";

/** One choice in a long-press menu. With `actions` it's a submenu of them. */
export interface ItemAction {
  id: string;
  label: string;
  /** The iOS menu's symbol. */
  systemImage: SFSymbol;
  /** The same choice's icon in the app's own sheet, on Android and the web. */
  icon: IconName;
  destructive?: boolean;
  /** Runs as she taps, for a choice that shows nothing over the closing menu (a toast is fine). */
  now?: boolean;
  onPress: () => void;
  actions?: ItemAction[];
}

/**
 * How long iOS takes to put a context menu away. An alert or a screen shown before then is dropped, as over a closing
 * sheet (`ActionSheet` in detail-chrome.tsx waits for the same reason).
 */
export const menuDismissMs = 450;

/** Each choice she can pick, a submenu's under its own: what the fallback sheet and VoiceOver list. */
export function flatActions(actions: readonly ItemAction[]): (ItemAction & { group?: string })[] {
  return actions.flatMap((action) => action.actions?.length ? action.actions.map((one) => ({ ...one, group: action.label })) : [action]);
}

/**
 * Whether expo-router's native menu is in this build: iOS, the new architecture, and its LinkPreview module linked.
 * Without it `Link.Menu` draws nothing at all, so the row would vanish rather than lose its menu.
 */
export function nativeMenu() {
  if (Platform.OS !== "ios" || (globalThis as { RN$Bridgeless?: boolean }).RN$Bridgeless !== true) return false;
  return !!requireOptionalNativeModule("ExpoRouterNativeLinkPreview");
}

function nativeItem(action: ItemAction, later: (action: ItemAction) => void): ReactElement {
  return action.actions?.length
    ? <Link.Menu key={action.id} title={action.label} icon={action.systemImage}>{action.actions.map((one) => nativeItem(one, later))}</Link.Menu>
    : <Link.MenuAction key={action.id} icon={action.systemImage} destructive={action.destructive} onPress={() => later(action)}>{action.label}</Link.MenuAction>;
}

/**
 * A row that a tap opens, as before, and a long press offers `actions` on. On iOS it's the system menu
 * (UIContextMenuInteraction on the row's own view, via expo-router's `Link.Menu`): the row lifts, with no preview.
 * Destructive choices go in their own section at the end. Elsewhere, and on iOS while VoiceOver is on, the row is an
 * ordinary button with the same choices as its actions, and a long press opens the app's own sheet: expo-router puts the
 * native menu's row in a wrapper with no size of its own, and rows in one are missing from the accessibility tree. With none, it's the row alone, laid out exactly the same. `children` is one pressable that takes `onPress`.
 */
export function ItemContextMenu({ href, title, actions, children }: { href: Href; title?: string; actions: readonly ItemAction[]; children: ReactElement<PressableProps> }) {
  const [open, setOpen] = useState(false), [used, setUsed] = useState(false), choices = flatActions(actions),
    native = actions.length > 0 && nativeMenu(), reader = useScreenReader(native);
  // A choice waits for the menu to go. One still waiting when the row goes (another day, another tab) is dropped, not
  // shown over whatever is there now; a second choice replaces the first.
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (pending.current) clearTimeout(pending.current); }, []);
  const later = (action: ItemAction) => {
    if (pending.current) clearTimeout(pending.current);
    pending.current = null;
    if (action.now) return action.onPress();
    pending.current = setTimeout(() => { pending.current = null; action.onPress(); }, menuDismissMs);
  };
  if (!actions.length) return cloneElement(children, { onPress: () => router.push(href) });
  // A sheet that's open stays until it's closed, even if VoiceOver goes off meanwhile.
  if (native && !reader && !open) {
    const plain = actions.filter((one) => !one.destructive), risky = actions.filter((one) => one.destructive);
    // No accessibilityActions here: with VoiceOver on, the row below is drawn instead, with them.
    // The row keeps "button" (a Link's slot would make it a "link"), and a tap still pushes, once, through the Link.
    return <Link href={href} push asChild>
      <Link.Trigger>{cloneElement(children, { role: "button", onPress: undefined })}</Link.Trigger>
      <Link.Menu>
        {plain.map((one) => nativeItem(one, later))}
        {risky.length > 0 && <Link.Menu inline>{risky.map((one) => nativeItem(one, later))}</Link.Menu>}
      </Link.Menu>
    </Link>;
  }
  const sheet: MenuAction[] = choices.map((one) => ({ title: one.label, icon: one.icon, destructive: one.destructive, detail: one.group, now: one.now, onPress: one.onPress }));
  const own = children.props.accessibilityActions ?? [];
  return <>
    {cloneElement(children, {
      onPress: () => router.push(href),
      onLongPress: () => { tap("hold"); setUsed(true); setOpen(true); },
      delayLongPress: 350,
      // The same choices for TalkBack and VoiceOver, from the same list.
      accessibilityActions: [...own, ...choices.map((one) => ({ name: one.id, label: one.group ? `${one.group}: ${one.label}` : one.label }))],
      onAccessibilityAction: (event: AccessibilityActionEvent) => {
        const picked = choices.find((one) => one.id === event.nativeEvent.actionName);
        if (picked) picked.onPress();
        else children.props.onAccessibilityAction?.(event);
      },
    })}
    {/* Drawn from the first long press on, so a long list of rows doesn't each carry a sheet it never opens. */}
    {used && <ActionSheet visible={open} title={title} actions={sheet} onClose={() => setOpen(false)} />}
  </>;
}
