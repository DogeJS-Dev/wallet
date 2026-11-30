/**
 * 0.8.0, beta: the app's one connection to a Ledger over WebHID. It opens a device the person
 * already allowed (navigator.hid.getDevices) without asking again; otherwise it shows the browser's
 * device chooser, which the browser allows only right after a click. The connection is closed when
 * the wallet locks or the device is unplugged. Exchanges can be logged (without data) for the
 * device check.
 */

import { DogecoinLedger, LEDGER_VENDOR_ID, LedgerError, WebHidTransport, type ExchangeRecord, type HidLike } from '@dogejs/ledger';
import { t } from '../lib/i18n.js';

export class LedgerConnection {
  readonly hid: HidLike | undefined;
  #client: DogecoinLedger | undefined;
  #transport: WebHidTransport | undefined;
  #opening: Promise<DogecoinLedger> | undefined;
  readonly #logs = new Set<(r: ExchangeRecord) => void>();

  constructor(hid: HidLike | undefined) {
    this.hid = hid;
  }

  /** WebHID exists here (Chrome and Edge on a computer). */
  get available(): boolean {
    return this.hid !== undefined;
  }

  get connected(): boolean {
    return this.#client !== undefined && this.#transport !== undefined && !this.#transport.disconnected;
  }

  get productName(): string | undefined {
    return this.#transport?.device.productName;
  }

  /** Logs every exchange (no data) while the returned function has not been called. */
  log(fn: (r: ExchangeRecord) => void): () => void {
    this.#logs.add(fn);
    return () => this.#logs.delete(fn);
  }

  /**
   * The connected Ledger. With `request`, shows the device chooser if no allowed device is
   * plugged in (call it from a click).
   */
  get(opts: { request: boolean } = { request: true }): Promise<DogecoinLedger> {
    if (this.connected) return Promise.resolve(this.#client!);
    if (this.#opening) return this.#opening;
    this.#opening = this.#open(opts.request).finally(() => (this.#opening = undefined));
    return this.#opening;
  }

  async #open(request: boolean): Promise<DogecoinLedger> {
    const hid = this.hid;
    if (!hid) throw new LedgerError('NO_WEBHID', t('ledgerconn.thisBrowserCannotTalk'));
    let transport: WebHidTransport | undefined;
    try {
      const allowed = (await hid.getDevices()).find((d) => d.vendorId === LEDGER_VENDOR_ID);
      if (allowed) transport = await WebHidTransport.open(hid, allowed);
    } catch {
      transport = undefined;
    }
    if (!transport) {
      if (!request) throw new LedgerError('NO_DEVICE', t('wallet.connectYourLedgerFirst'));
      transport = await WebHidTransport.request(hid);
    }
    this.#transport = transport;
    transport.onDisconnect(() => {
      if (this.#transport === transport) {
        this.#transport = undefined;
        this.#client = undefined;
      }
    });
    this.#client = new DogecoinLedger(transport, { onExchange: (r) => this.#logs.forEach((l) => l(r)) });
    return this.#client;
  }

  async close(): Promise<void> {
    const tq = this.#transport;
    this.#transport = undefined;
    this.#client = undefined;
    await tq?.close().catch(() => undefined);
  }
}
