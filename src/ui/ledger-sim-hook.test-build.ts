/**
 * TEST BUILD ONLY (build.mjs --test-ledger-sim): a simulated Ledger behind a fake navigator.hid,
 * so the end-to-end test can run the whole Ledger flow without a device. It is active only when
 * the test page sets `window.__DOGEJS_TEST_LEDGER__` before the app starts (Playwright init
 * script), and it exposes controls as `window.__dogejsLedgerSim`. It holds a TEST seed given by the
 * test. Never in a production build: build.mjs refuses to write a build with it into the site and
 * checks that the production bundle has none of it.
 */
import type { HidLike } from '@dogejs/ledger';
import { FakeHid, SimulatedLedger, type SimPrompt } from '@dogejs/ledger/simulator';

interface TestLedgerConfig {
  mnemonic: string;
  appName?: string;
  appVersion?: string;
  state?: 'app' | 'dashboard' | 'locked';
  /** 'auto' approves every screen; 'manual' waits for approve() / reject(). */
  mode?: 'auto' | 'manual';
}

export const TEST_LEDGER_MARKER = 'DOGEJS-TEST-BUILD-SIMULATED-LEDGER';

export function testHid(): HidLike | undefined {
  const g = globalThis as unknown as { __DOGEJS_TEST_LEDGER__?: TestLedgerConfig; __dogejsLedgerSim?: unknown };
  const cfg = g.__DOGEJS_TEST_LEDGER__;
  if (!cfg || typeof cfg.mnemonic !== 'string') return undefined;
  const pending: { prompt: SimPrompt; resolve: (yes: boolean) => void }[] = [];
  let mode = cfg.mode ?? 'auto';
  const sim = new SimulatedLedger({
    mnemonic: cfg.mnemonic,
    ...(cfg.appName ? { appName: cfg.appName } : {}),
    ...(cfg.appVersion ? { appVersion: cfg.appVersion } : {}),
    ...(cfg.state ? { state: cfg.state } : {}),
    confirm: (prompt) => (mode === 'auto' ? true : new Promise<boolean>((resolve) => pending.push({ prompt, resolve }))),
  });
  const hid = new FakeHid(sim, { productName: `Simulated Ledger (${TEST_LEDGER_MARKER})`, latencyMs: 5 });
  g.__dogejsLedgerSim = {
    marker: TEST_LEDGER_MARKER,
    setMode: (m: 'auto' | 'manual') => (mode = m),
    setState: (s: 'app' | 'dashboard' | 'locked') => (sim.state = s),
    pending: () => pending.map((p) => p.prompt),
    shown: () => sim.shown.slice(),
    approve: () => pending.shift()?.resolve(true) !== undefined,
    reject: () => pending.shift()?.resolve(false) !== undefined,
    unplug: () => hid.unplug(),
    requests: () => hid.requests,
    cancelChooser: (v: boolean) => (hid.chooserCancels = v),
  };
  return hid;
}
