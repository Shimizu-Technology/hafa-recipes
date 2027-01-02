import { cloneElement, useEffect, useRef, useState, type ComponentType, type ReactElement, type ReactNode } from "react";
import { Platform, type AccessibilityActionEvent, type PressableProps } from "react-native";
import { router, type Href } from "expo-router";
import { requireNativeView, requireOptionalNativeModule } from "expo";
import type { SFSymbol } from "sf-symbols-typescript";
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

const linkPreview = "ExpoRouterNativeLinkPreview";
/**
 * Whether expo-router's native menu is in this build: iOS, the new architecture, and its LinkPreview module linked.
 * Without it the views below can't be drawn at all, so the row would vanish rather than lose its menu.
 */
export function nativeMenu() {
  if (Platform.OS !== "ios" || (globalThis as { RN$Bridgeless?: boolean }).RN$Bridgeless !== true) return false;
  return !!requireOptionalNativeModule(linkPreview);
}

interface NativeChoice { identifier: string; title: string; icon?: SFSymbol; destructive?: boolean; displayInline?: boolean; onSelected: () => void; children?: ReactNode }
let views: { Row: ComponentType<{ children: ReactNode }>; Choice: ComponentType<NativeChoice> } | undefined;
/**
 * The views `Link.Menu` draws (expo-router 57), used without the Link: it wraps its row in `display: contents`, a view
 * with no size, and iOS leaves everything in one out of the accessibility tree. VoiceOver, Voice Control and Switch
 * Control all read that tree. Here the row's view is as big as the row.
 */
const nativeViews = () => views ??= { Row: requireNativeView(linkPreview, "NativeLinkPreviewView"), Choice: requireNativeView(linkPreview, "LinkPreviewNativeActionView") };
const nothing = () => undefined;

function NativeChoices({ actions, later }: { actions: readonly ItemAction[]; later: (action: ItemAction) => void }) {
  const { Choice } = nativeViews();
  return actions.map((one) => one.actions?.length
    ? <Choice key={one.id} identifier={one.id} title={one.label} icon={one.systemImage} onSelected={nothing}><NativeChoices actions={one.actions} later={later} /></Choice>
    : <Choice key={one.id} identifier={one.id} title={one.label} icon={one.systemImage} destructive={one.destructive} onSelected={() => later(one)} />);
}

/**
 * A row that a tap opens, as before, and a long press offers `actions` on. On iOS it's the system menu
 * (UIContextMenuInteraction on the row's own view): the row lifts, with no preview. Destructive choices go in their own
 * section at the end. Elsewhere a long press opens the app's own sheet. Either way the row is an ordinary button with the
 * same choices as its accessibility actions, whatever is turned on: nothing tells an app about Voice Control. With none,
 * it's the row alone, laid out exactly the same. `children` is one pressable that takes `onPress`.
 */
export function ItemContextMenu({ href, title, actions, children }: { href: Href; title?: string; actions: readonly ItemAction[]; children: ReactElement<PressableProps> }) {
  const [open, setOpen] = useState(false), [used, setUsed] = useState(false), choices = flatActions(actions), native = actions.length > 0 && nativeMenu();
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
  const own = children.props.accessibilityActions ?? [];
  const row = cloneElement(children, {
    onPress: () => router.push(href),
    ...(native ? {} : { onLongPress: () => { tap("hold"); setUsed(true); setOpen(true); }, delayLongPress: 350 }),
    accessibilityActions: [...own, ...choices.map((one) => ({ name: one.id, label: one.group ? `${one.group}: ${one.label}` : one.label }))],
    onAccessibilityAction: (event: AccessibilityActionEvent) => {
      const picked = choices.find((one) => one.id === event.nativeEvent.actionName);
      if (picked) picked.onPress();
      else children.props.onAccessibilityAction?.(event);
    },
  });
  if (native) {
    const { Row, Choice } = nativeViews(), plain = actions.filter((one) => !one.destructive), risky = actions.filter((one) => one.destructive);
    return <Row>
      {row}
      <Choice identifier="menu" title="" onSelected={nothing}>
        <NativeChoices actions={plain} later={later} />
        {risky.length > 0 && <Choice identifier="risky" title="" displayInline onSelected={nothing}><NativeChoices actions={risky} later={later} /></Choice>}
      </Choice>
    </Row>;
  }
  const sheet: MenuAction[] = choices.map((one) => ({ title: one.label, icon: one.icon, destructive: one.destructive, detail: one.group, now: one.now, onPress: one.onPress }));
  return <>
    {row}
    {/* Drawn from the first long press on, so a long list of rows doesn't each carry a sheet it never opens. */}
    {used && <ActionSheet visible={open} title={title} actions={sheet} onClose={() => setOpen(false)} />}
  </>;
}
