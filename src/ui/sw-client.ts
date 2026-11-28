/**
 * Service worker client. The worker (src/static/sw.js) pins the installed app version: it keeps
 * serving the files of the pinned build until the user accepts an update here. See sw.js for the
 * full model and its limits.
 */

export interface SwInfo {
  buildHash: string;
  appVersion: string;
  pinned: string | null;
}

function ask(sw: ServiceWorker): Promise<SwInfo | null> {
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    const t = setTimeout(() => resolve(null), 4000);
    ch.port1.onmessage = (e: MessageEvent) => {
      clearTimeout(t);
      const d = e.data as Partial<SwInfo> | null;
      resolve(d && typeof d.buildHash === 'string' ? { buildHash: d.buildHash, appVersion: String(d.appVersion ?? ''), pinned: typeof d.pinned === 'string' ? d.pinned : null } : null);
    };
    sw.postMessage({ type: 'GET_VERSION' }, [ch.port2]);
  });
}

function accept(sw: ServiceWorker): Promise<boolean> {
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    const t = setTimeout(() => resolve(false), 10_000);
    ch.port1.onmessage = (e: MessageEvent) => {
      clearTimeout(t);
      resolve((e.data as { ok?: boolean } | null)?.ok === true);
    };
    sw.postMessage({ type: 'ACCEPT_UPDATE' }, [ch.port2]);
  });
}

export interface SwHandlers {
  /** The build that is running (pinned). */
  onRunning: (info: SwInfo) => void;
  /** A different build is installed and waiting for the user's decision. */
  onUpdate: (next: SwInfo, running: string | null, install: () => Promise<void>) => void;
  onError: (message: string) => void;
}

export async function setupServiceWorker(h: SwHandlers): Promise<void> {
  if (!('serviceWorker' in navigator)) {
    h.onError('This browser has no service worker support: the app will not work offline and cannot pin its version.');
    return;
  }
  let reg: ServiceWorkerRegistration;
  try {
    reg = await navigator.serviceWorker.register('sw.js', { scope: './', updateViaCache: 'none' });
  } catch {
    h.onError('The service worker could not be registered: the app will not work offline and cannot pin its version.');
    return;
  }
  let accepting = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (accepting) location.reload();
  });
  const offered = new Set<string>();
  const check = async (): Promise<void> => {
    const active = reg.active;
    let running: string | null = null;
    if (active) {
      const info = await ask(active);
      if (info) {
        running = info.pinned ?? info.buildHash;
        h.onRunning({ ...info, buildHash: running });
        if (info.pinned && info.pinned !== info.buildHash && !offered.has(info.buildHash)) {
          offered.add(info.buildHash);
          h.onUpdate(info, info.pinned, async () => {
            accepting = true;
            if (await accept(active)) location.reload();
          });
        }
      }
    }
    const waiting = reg.waiting;
    // A waiting worker is an update only if another build is already active (not on first install).
    if (waiting && active) {
      const info = await ask(waiting);
      if (info && info.buildHash !== running && !offered.has(info.buildHash)) {
        offered.add(info.buildHash);
        h.onUpdate(info, running, async () => {
          accepting = true;
          await accept(waiting);
        });
      }
    }
  };
  reg.addEventListener('updatefound', () => {
    const nw = reg.installing;
    nw?.addEventListener('statechange', () => {
      if ((nw.state === 'installed' && reg.active) || nw.state === 'activated') void check();
    });
  });
  await navigator.serviceWorker.ready;
  await check();
}
