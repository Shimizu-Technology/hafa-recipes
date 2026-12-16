import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyState, type Bootstrap, type DeviceState } from "./models";

const mock = vi.hoisted(() => ({
  api: {} as any,
  saved: null as DeviceState | null,
  state: null as DeviceState | null,
  user: "user-synth-1",
  lease: 1,
  holdWrite: undefined as Promise<void> | undefined,
}));

vi.mock("expo-image", () => ({ Image: {} }));
vi.mock("react-native", () => ({
  Alert: { alert: vi.fn() },
  Platform: { OS: "ios" },
  AppState: {
    currentState: "active",
    addEventListener: () => ({ remove() {} }),
  },
}));
vi.mock("@clerk/expo", () => ({
  useAuth: () => ({ userId: mock.user, sessionId: `session-${mock.user}`, getToken: async () => "token" }),
  useClerk: () => ({
    signOut: vi.fn(),
    get session() {
      return { id: `session-${mock.user}`, user: { id: mock.user } };
    },
  }),
}));
vi.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "when-unlocked-this-device-only",
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
vi.mock("expo-crypto", () => ({ randomUUID: () => "uuid-synth" }));
vi.mock("@react-native-community/netinfo", () => ({
  default: { addEventListener: () => () => {} },
}));
vi.mock("./config", () => ({ configuration: { clerkEnvironment: "test", clerkKey: "test", apiBase: "https://service.example" } }));
vi.mock("./api", async (original) => ({ ...(await original<object>()), createBabyApi: () => mock.api }));
vi.mock("./vault", async (original) => ({
  ...(await original<typeof import("./vault")>()),
  storageKey: () => "key",
  createVault: () => ({
    write: async () => {},
    read: async () => null,
    clear: async () => {},
    retire() {},
  }),
}));
vi.mock("./device-vault", () => ({
  createDeviceVault: () => ({
    read: async () => mock.saved,
    write: async (s: DeviceState) => {
      if (mock.holdWrite) await mock.holdWrite;
      mock.state = s;
    },
    clear: async () => {},
    retire() {},
  }),
}));
vi.mock("../modules/hafa-baby-share/src", () => ({ clearPendingShares: vi.fn() }));
vi.mock("./care-widget", () => ({
  createCareWidget: () => ({
    publish: vi.fn(async () => {}),
    flush: vi.fn(async () => null),
    clear: vi.fn(async () => {}),
    erase: vi.fn(async () => {}),
    adopt: vi.fn(async () => {}),
    activities: vi.fn(async () => {}),
    visibleFeeds: (_state: unknown, rows: unknown) => rows,
    stopped: vi.fn(() => false),
  }),
}));
vi.mock("./files", () => ({ clearFiles: vi.fn(async () => {}), removeLocal: vi.fn(async () => {}), uploadFile: vi.fn() }));
vi.mock("./reminders", () => ({
  clearReminders: vi.fn(async () => {}),
  reconcileReminders: vi.fn(async () => {}),
  reconcileCopies: vi.fn(async () => {}),
  reconcileMedicineReminders: vi.fn(async () => {}),
  scheduledNotifications: async () => [],
}));
vi.mock("./share-session-state", () => ({ revokeShareSession: vi.fn(async () => {}) }));
vi.mock("./push-native", () => ({
  nativePushDevice: () => ({
    ensure: vi.fn(async () => true),
    end: vi.fn(async () => {}),
    installation: async () => "install-synth",
    forget: vi.fn(),
  }),
}));

vi.mock("@/lib/context", () => import("./context"));
vi.mock("@/lib/history", () => import("./history"));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/outbox", () => import("./outbox"));
vi.mock("expo-router", async () => ({ useFocusEffect: (fn: () => () => void) => React.useEffect(fn, [fn]) }));
import { commitConsent, withConsentProfile } from "./ai-consent";
import { BabyProvider, useBaby } from "./context";
import { ApiError } from "./api";

// A bootstrap whose order against a consent change is unknown is read again, never merged or shown as a failure (#1214).
const boot = (state: string, granted: boolean): Bootstrap => ({
  generation: 1, active: true, children: [], ai_available: true,
  profile: { display_name: "Parent Synth", timezone: "UTC", ai_consent: true },
  ask_actions: { consent_version: 1, granted, offered: true, state },
});
const settle = async () => {
  for (let i = 0; i < 60; i++) await Promise.resolve();
};
let baby!: ReturnType<typeof useBaby>;
let renderer: ReactTestRenderer | undefined;
function Probe() {
  baby = useBaby();
  return null;
}
const api = (overrides: Record<string, unknown>) => ({
  identity: vi.fn(async () => ({ id: "owner-synth-1" })),
  records: vi.fn(async () => ({ items: [], total: 0, has_more: false })),
  lease: () => mock.lease,
  assertLease: (captured: number) => {
    if (captured !== mock.lease) throw new ApiError("Lease expired", 410, true);
  },
  ...overrides,
});
async function mount() {
  await act(async () => {
    renderer = create(React.createElement(BabyProvider, null, React.createElement(Probe)));
    await settle();
  });
}
const pass = async () => act(async () => {
  void baby.sync();
  for (let i = 0; i < 8; i++) await settle();
});

describe("consent's order across sync (#1214)", () => {
  beforeEach(() => {
    mock.saved = { ...emptyState(), bootstrap: boot("1.1.2", true) } as DeviceState;
    mock.state = null;
    mock.lease = 1;
  });
  afterEach(async () => {
    if (renderer) await act(async () => { renderer!.unmount(); });
    renderer = undefined;
    vi.restoreAllMocks();
  });

  it.each(["grant", "AI off"])("persists the later cross-phone update after a local %s lands first", async action => {
    const granting = action === "grant";
    const bootstrap = vi.fn(async () => boot("1.1.1", !granting));
    mock.api = api({ bootstrap, bootstrapsAnswered: () => bootstrap.mock.calls.length });
    await mount();
    await act(async () => {
      if (granting) {
        await commitConsent(baby, 1, async () => boot("1.1.2", true).ask_actions,
          (now, actions) => ({ ...now, ask_actions: actions }), actions => actions?.state);
      } else {
        await commitConsent(baby, 1, async () => ({ ...boot("1.1.1", true).profile, ai_consent: false }), withConsentProfile);
      }
    });
    expect(mock.state?.bootstrap?.ask_actions?.granted).toBe(granting);
    expect(baby.latest().bootstrap?.profile.ai_consent).toBe(granting);
    const fresh = boot("1.3.4", true);
    if (granting) delete fresh.ask_actions;
    bootstrap.mockResolvedValue(fresh);
    await pass();
    for (const saved of [baby.latest(), mock.state]) {
      expect(saved?.bootstrap?.profile.ai_consent).toBe(true);
      expect(saved?.bootstrap?.ask_actions).toEqual(fresh.ask_actions);
    }
  });

  it("reads again, silently, when a bootstrap's order against a consent change is unknown", async () => {
    const bootstrap = vi.fn(async () => boot("1.1.2", true));
    mock.api = api({ bootstrap, consentOrdered: () => true });
    await mount();
    const before = bootstrap.mock.calls.length;
    bootstrap.mockRejectedValueOnce(new ApiError("Your AI permission changed. Reading it again.", 410, true, undefined, "consent_reread"))
      .mockResolvedValueOnce(boot("1.1.3", false));
    await pass();
    expect(bootstrap.mock.calls.length - before).toBe(2);
    expect(baby.latest().bootstrap!.ask_actions).toMatchObject({ granted: false, state: "1.1.3" });
    expect(baby.error).toBe("");
  });

  it("doesn't merge a bootstrap a consent change answered over while it was merging, and reads again", async () => {
    const bootstrap = vi.fn(async () => boot("1.1.2", true));
    const ordered = vi.fn(() => true);
    mock.api = api({ bootstrap, consentOrdered: ordered });
    await mount();
    ordered.mockClear();
    const stale = boot("1.1.1", true);
    const before = bootstrap.mock.calls.length;
    let release!: () => void;
    mock.holdWrite = new Promise<void>(resolve => { release = resolve; });
    let blocker!: Promise<void>;
    bootstrap.mockImplementationOnce(async () => {
      blocker = baby.commit(s => s);
      return stale;
    }).mockResolvedValueOnce(boot("1.1.4", false));
    await act(async () => {
      void baby.sync();
      try {
        await settle();
        // The response has arrived, but its merge is behind the vault write.
        expect(blocker).toBeDefined();
        expect(baby.pendingWrites()).not.toBe(blocker);
        expect(ordered).not.toHaveBeenCalled();
        ordered.mockReturnValueOnce(false);
      } finally {
        mock.holdWrite = undefined;
        release();
      }
      for (let i = 0; i < 8; i++) await settle();
    });
    expect(ordered).toHaveBeenNthCalledWith(1, stale);
    expect(bootstrap.mock.calls.length - before).toBe(2);
    expect(baby.latest().bootstrap!.ask_actions).toMatchObject({ granted: false, state: "1.1.4" });
  });

  it("stops reading again after 3 in a row, leaving the next timed pass to it", async () => {
    const bootstrap = vi.fn(async () => boot("1.1.2", true));
    mock.api = api({ bootstrap, consentOrdered: () => true });
    await mount();
    const before = bootstrap.mock.calls.length;
    bootstrap.mockRejectedValue(new ApiError("Your AI permission changed. Reading it again.", 410, true, undefined, "consent_reread"));
    await pass();
    expect(bootstrap.mock.calls.length - before).toBe(4);
    expect(baby.latest().bootstrap!.ask_actions).toMatchObject({ granted: true, state: "1.1.2" });
  });
});
