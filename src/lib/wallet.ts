/**
 * The wallet controller: everything the UI needs, with no DOM access. All state that touches keys
 * lives here; the UI only gets public data and calls methods.
 *
 * Key lifecycle:
 * - create/restore: the phrase is turned into the 64-byte BIP39 seed, the seed is encrypted
 *   (vault.ts) and stored, then the account node m/44'/coin'/0' is derived and the seed bytes are
 *   wiped. Only the account node (private) is kept, in memory, while unlocked.
 * - unlock: decrypt seed -> derive account node -> wipe seed.
 * - lock: wipe the account node (HDNode.wipe), drop every derived object and cached chain data,
 *   abort requests in flight, stop every watcher. JavaScript cannot guarantee that no copy survives
 *   in memory (garbage collector copies, immutable strings such as the phrase typed at creation):
 *   this is best effort.
 *
 * Watch-only mode (new in 0.2.0): opened from a watch-only file (watchonly.ts). Only the account
 * xpub is stored and held; nothing can be signed (getKey throws WATCH_ONLY). It can show balance,
 * history and receive addresses, and write unsigned transaction files for signing elsewhere.
 *
 * Servers (new in 0.2.0):
 * - before a server is used, its network is read from its genesis block hash and must equal the
 *   wallet's network; a server on another network is refused and named;
 * - with two or more servers and an agreement count of 2+, address histories must agree too, and a
 *   disagreement puts the wallet in a "servers disagree" state that blocks sending;
 * - each server's health (last successful check) comes from per-server address watchers' `poll`
 *   events, and from the network check.
 *
 * Verified confirmations (new in 0.3.0, verify/): after each refresh, confirmed transactions are
 * checked on this device against merkle proofs and block headers from the servers, with proof of
 * work verified in a Web Worker. A transaction whose check FAILED is treated as an attack or a broken
 * server: its coins are left out of the balance and cannot be spent (send, transaction files).
 */

import {
  BackendError,
  PublicServiceBackend,
  assertNetwork,
  watchAddress,
  watchTransaction,
  type ChainBackend,
  type DisagreementGroup,
  type FeeEstimates,
  type Utxo as BackendUtxo,
  type TxStatus,
  type BudgetStatus,
  type PublicPoolStatus,
} from '@dogejs/backends';
import { HDNode, createTxFile, decodeTransaction, entropyToMnemonic, getTxid, mnemonicToEntropy, mnemonicToSeed, serializeTxFile, validateMnemonic, type Network } from '@dogejs/core';
import { AccountView, accountFromSeed, accountPath, coreNetwork, privateKeyFor, type Chain, type DerivedAddress } from './account.js';
import { combineEndpoints, defaultEndpointFactory, endpointLabel, type BackendFactory, type EndpointFactory } from './backend.js';
import { wipe } from './bytes.js';
import { WalletError, findBackendError, userMessage } from './errors.js';
import { reduceHistory, shapeFromBackendTx, shapeFromCoreTx, type HistoryEntry, type TxRecord } from './history.js';
import { previewMessage, signWithKey } from './message.js';
import { Outbox, type OutboxEntry } from './outbox.js';
import { GAP_LIMIT, scanChain, type ScannedAddress } from './scan.js';
import { DEFAULT_FEE_RATE, SendFlow, type DeviceProgress, type PrepareContext, type Review, type SendState } from './send.js';
import { defaultSettings, newDeviceSettings, validateSettings, withEndpoints, type Settings, type WalletNetwork } from './settings.js';
import { STORE_KEYS, wipeStore, type KeyValueStore } from './storage.js';
import { reviewTxFile, signTxFile, type OwnAddress, type SignedFile, type TxFileContext, type TxFileReview } from './txfile.js';
import { computeBalance, spendableUtxos, verifyUtxos, type Balance, type WalletUtxo } from './utxos.js';
import { decryptVault, encryptSeed, envelopeMethod, resealWithoutPhrase, vaultMayHoldPhrase, type VaultContents, type VaultCryptoOptions, type VaultMethod } from './vault.js';
import { QUIZ_QUESTIONS, checkQuiz } from './quiz.js';
import { AttemptLimiter, LimiterWait, type LimiterStatus } from './limiter.js';
import { checkPin } from './pin.js';
import { validateEndpointUrl } from './settings.js';
import { exportWatchOnly, parseWatchOnly, type WatchOnlyInfo } from './watchonly.js';
import { LEDGER_ACCOUNT_PATH, parseLedgerAccount, serializeLedgerAccount, signReviewOnDevice, deviceError, type LedgerAccountInfo } from './hardware.js';
import type { DogecoinLedger } from '@dogejs/ledger';
import { rulesFor, type Rules } from './verify/policy.js';
import { FREE_CHANGE_GAP, FREE_HEALTH_SECONDS, FREE_HISTORY_LIMIT, FREE_RECEIVE_GAP, FREE_TRACK_SECONDS, freeUrlFor } from './public-service.js';
import type { Verifier } from './verify/protocol.js';
import { VerificationService, type ServiceLimits, type VerifyState } from './verify/service.js';
import { EsploraProofSource, MultiProofSource, type ProofSource } from './verify/source.js';
import { t } from './i18n.js';

/** Confirmations after which a sent payment is no longer followed. */
export const TRACK_CONFIRMATIONS = 6;

export interface WalletDeps {
  store: KeyValueStore;
  /** Makes the backend for one server URL. Default: EsploraBackend. */
  endpointFactory?: EndpointFactory;
  /** 0.1.0-style factory for the combined backend (tests). Used instead of endpointFactory when given. */
  backendFactory?: BackendFactory;
  vault?: VaultCryptoOptions;
  /** Delay helper (tests pass an instant one). */
  sleep?: (ms: number) => Promise<void>;
  /** Seconds between per-server health polls; 0 turns the health watchers off. Default 30. */
  healthPollSeconds?: number;
  /** Seconds between checks of a sent transaction; 0 turns tracking off. Default 20. */
  trackPollSeconds?: number;
  /** Clock for the PIN attempt limiter (tests). Default Date.now. */
  now?: () => number;
  /**
   * Verified confirmations (0.3.0). Without it the wallet cannot check confirmations and shows
   * them as "reported by server" (as 0.2.0 did). The app passes a Web Worker verifier.
   */
  verification?: {
    verifier: Verifier;
    /** Where proofs and headers come from. Default: the configured servers' Esplora routes. */
    sourceFor?: (urls: readonly string[]) => ProofSource;
    limits?: Partial<ServiceLimits>;
    /** Tests only: rule set to check against instead of the wallet network's. Never set by the app. */
    rules?: Rules;
  };
}

export type EndpointState = 'unknown' | 'ok' | 'error' | 'wrong-network';

export interface EndpointHealth {
  url: string;
  label: string;
  state: EndpointState;
  /** Network the server reported (genesis hash). */
  network?: string;
  /** Last successful check, ms since epoch. */
  lastOk?: number;
  lastError?: string;
}

export type Problem =
  | { kind: 'wrong-network'; message: string }
  | { kind: 'disagree'; message: string; groups: readonly DisagreementGroup[] };

export type TrackPhase = 'waiting' | 'pending' | 'confirmed' | 'reorged';

export interface TrackState {
  txid: string;
  phase: TrackPhase;
  confirmations: number;
  /** Last successful check, ms since epoch. */
  lastChecked?: number;
  reorgReason?: string;
  error?: string;
}

export interface Snapshot {
  status: 'idle' | 'loading' | 'ready' | 'error';
  error?: string;
  /** A state that blocks sending and needs the user's attention. */
  problem?: Problem;
  updatedAt?: number;
  tip?: number;
  balance: Balance;
  history: HistoryEntry[];
  /** Scanned receive addresses (index 0 .. lastUsed + gap). */
  receiveAddresses: ScannedAddress[];
  nextReceiveIndex: number;
  nextChangeIndex: number;
  /** UTXOs the endpoint reported that failed verification against their transaction. */
  rejectedUtxos: number;
  outbox: OutboxEntry[];
  endpoints: EndpointHealth[];
  /** Sent payments being followed by txid. */
  tracking: Record<string, TrackState>;
  /** Raw transactions downloaded in the last refresh (for the record; history no longer needs them). */
  rawFetches: number;
  /** 0.3.0: confirmation checks by txid (absent = reported by server, not checked). */
  verification: Record<string, VerifyState>;
  /** 0.3.0: whether confirmation checks run (available and switched on in Settings). */
  verifyActive: boolean;
  /** 0.10.0: requests of the free public service in the last refresh (BlockCypher, Blockchair), for the record. */
  serviceRequests?: { blockcypher: number; blockchair: number; sochain?: number; dogechain?: number };
  /**
   * 0.12.0: the balance and history shown are the last ones this page saw for the same account, at this
   * time (ms), kept in memory only across a lock. Cleared by the next successful refresh. While set,
   * `updatedAt` is undefined and `status` is not 'ready', so nothing can be sent from these numbers.
   */
  asOf?: number;
}

const ZERO: Balance = { confirmed: 0n, unconfirmed: 0n, spendable: 0n, reserved: 0n, total: 0n };

function emptySnapshot(): Snapshot {
  return {
    status: 'idle',
    balance: ZERO,
    history: [],
    receiveAddresses: [],
    nextReceiveIndex: 0,
    nextChangeIndex: 0,
    rejectedUtxos: 0,
    outbox: [],
    endpoints: [],
    tracking: {},
    rawFetches: 0,
    verification: {},
    verifyActive: false,
  };
}

async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (tq: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  });
  await Promise.all(workers);
  return out;
}

interface Member {
  url: string;
  label: string;
  backend: ChainBackend;
  verified: boolean;
}

export class Wallet {
  readonly #d: {
    store: KeyValueStore;
    endpointFactory: EndpointFactory;
    backendFactory: BackendFactory | undefined;
    vault: VaultCryptoOptions;
    sleep: (ms: number) => Promise<void>;
    healthPollSeconds: number;
    trackPollSeconds: number;
    verification: WalletDeps['verification'];
  };
  readonly #limiter: AttemptLimiter;
  #lockMethod: VaultMethod | undefined;
  /** 0.7.0: the vault still holds the recovery phrase (backup not done yet). */
  #backupPending = false;
  #settings: Settings = defaultSettings();
  #hasVault = false;
  #watchInfo: WatchOnlyInfo | undefined;
  /** 0.8.0: a Ledger account on this device (public data only). */
  #ledgerInfo: LedgerAccountInfo | undefined;
  #node: HDNode | undefined;
  #view: AccountView | undefined;
  #outbox: Outbox | undefined;
  #backend: ChainBackend | undefined;
  #members: Member[] = [];
  #health: EndpointHealth[] = [];
  #raw = new Map<string, string>();
  #utxos: WalletUtxo[] = [];
  #snapshot: Snapshot = emptySnapshot();
  /** 0.12.0: the last refreshed balance and history of the account that was open (memory only). */
  #lastSeen: { key: string; at: number; balance: Balance; history: HistoryEntry[]; tip?: number } | undefined;
  #refreshing: Promise<Snapshot> | undefined;
  #abort: AbortController | undefined;
  #failures = 0;
  #receiveOffset = 0;
  #healthWatchers: (() => void)[] = [];
  #healthAddress: string | undefined;
  #trackers = new Map<string, () => void>();
  #tracking = new Map<string, TrackState>();
  #refreshTimer: ReturnType<typeof setTimeout> | undefined;
  #fees: { at: number; value: FeeEstimates | undefined } | undefined;
  #ownCache: { key: string; map: Map<string, OwnAddress> } | undefined;
  readonly #listeners = new Set<(s: Snapshot) => void>();
  #lockListeners = new Set<() => void>();

  constructor(deps: WalletDeps) {
    this.#d = {
      store: deps.store,
      endpointFactory: deps.endpointFactory ?? defaultEndpointFactory,
      backendFactory: deps.backendFactory,
      vault: deps.vault ?? {},
      sleep: deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
      healthPollSeconds: deps.healthPollSeconds ?? 30,
      trackPollSeconds: deps.trackPollSeconds ?? 20,
      verification: deps.verification,
    };
    this.#limiter = new AttemptLimiter(deps.store, deps.now ?? Date.now);
  }

  /* ------------------------------------------------------------ verified confirmations */

  #verify: VerificationService | undefined;

  /** The device can check confirmations (a verifier is available). */
  get verificationAvailable(): boolean {
    return this.#d.verification !== undefined;
  }

  #failed(): ReadonlySet<string> {
    return this.#verify?.failedTxids() ?? new Set<string>();
  }

  #ensureVerify(): VerificationService | undefined {
    const v = this.#d.verification;
    if (!v || !this.#settings.verifyConfirmations || !this.#view) return undefined;
    // 0.10.0: the free public service sends no block headers or proofs: confirmations stay "Reported by server".
    if (this.freeService) return undefined;
    if (!this.#verify) {
      const urls = this.#settings.endpoints[this.#settings.network];
      if (urls.length === 0) return undefined;
      const source = v.sourceFor ? v.sourceFor(urls) : new MultiProofSource(urls.map((u, i) => new EsploraProofSource({ baseUrl: u, label: endpointLabel(i).replace(/^s/, 'S') })));
      this.#verify = new VerificationService({
        rules: v.rules ?? rulesFor(this.#settings.network),
        verifier: v.verifier,
        source,
        ...(v.limits ? { limits: v.limits } : {}),
        onChange: () => this.#onVerifyChange(),
      });
    }
    return this.#verify;
  }

  #stopVerify(): void {
    this.#verify?.stop();
    this.#verify = undefined;
  }

  #onVerifyChange(): void {
    if (!this.#view || !this.#verify) return;
    this.#snapshot = {
      ...this.#snapshot,
      verification: this.#verify.states(),
      verifyActive: true,
      balance: computeBalance(this.#utxos, this.#outbox?.reserved() ?? new Set(), this.#failed()),
    };
    this.#emit();
  }

  /** Waits until queued confirmation checks are done (tests, UI "check now"). */
  async verificationIdle(): Promise<void> {
    await this.#verify?.idle();
  }

  /** Why this transaction's coins are blocked, if its verification failed. */
  blockedReason(txid: string): string | undefined {
    const st = this.#verify?.stateOf(txid.toLowerCase());
    return st?.state === 'failed' ? t('wallet.itSpendsACoin', { v: txid.slice(0, 12) }) : undefined;
  }

  /* ------------------------------------------------------------ free public service (0.10.0) */

  /** The wallet's only server for this network is the free public services (0.17.0: on mainnet, or SoChain's test network). */
  get freeService(): boolean {
    const urls = this.#settings.endpoints[this.#settings.network];
    const free = freeUrlFor(this.#settings.network);
    return free !== undefined && urls.length === 1 && urls[0] === free;
  }

  /**
   * 0.17.0: no server is set for this network, and the free services may be used by themselves (the setting
   * is on and this build has them for the network). Home connects them then (see `useFreeServices`).
   */
  get freeServicesAvailable(): boolean {
    return this.#settings.endpoints[this.#settings.network].length === 0 && this.#settings.freeServices && freeUrlFor(this.#settings.network) !== undefined;
  }

  /** 0.17.0: makes the free services this network's server (no "Use this" press). False when not available. */
  async useFreeServices(): Promise<boolean> {
    const url = freeUrlFor(this.#settings.network);
    if (!this.freeServicesAvailable || url === undefined) return false;
    await this.saveSettings(withEndpoints(this.#settings, this.#settings.network, [url], 1));
    return true;
  }

  /**
   * 0.17.0: "Use your own server only" (`on` false): the free services are not used by themselves any more,
   * and if they are this network's server now, it is removed. `on` true allows them again.
   */
  async setFreeServices(on: boolean): Promise<void> {
    let next: Settings = { ...this.#settings, freeServices: on };
    if (!on) for (const net of ['mainnet', 'testnet'] as const) {
      const free = freeUrlFor(net);
      if (free !== undefined && next.endpoints[net].length === 1 && next.endpoints[net][0] === free) next = withEndpoints(next, net, [], 1);
    }
    await this.saveSettings(next);
  }

  /** 0.17.0: the free services' snapshot (each service's state, allowance, sending), or undefined when not in use. */
  publicStatus(): PublicPoolStatus | undefined {
    return this.#publicBackend()?.status();
  }

  /** 0.17.0: when the free services can take a request again, if none can now (unix ms). */
  freeNextAt(): number | undefined {
    const pub = this.#publicBackend();
    if (!pub || pub.canAfford(1)) return undefined;
    return pub.whenFits(1);
  }

  #publicBackend(): PublicServiceBackend | undefined {
    if (!this.freeService) return undefined;
    let b: ChainBackend;
    try {
      b = this.backend();
    } catch {
      return undefined;
    }
    return b instanceof PublicServiceBackend ? b : undefined;
  }

  /** Remaining requests of the free public service (BlockCypher), or undefined when it is not in use. */
  publicBudget(): BudgetStatus | undefined {
    return this.#publicBackend()?.budget().blockcypher;
  }

  /** Whether the full address scan (gap 20) was already done with the free service on this network. */
  async #fullScanDone(): Promise<boolean> {
    return (await this.#d.store.get(STORE_KEYS.freeScan(this.#settings.network))) !== undefined;
  }

  /**
   * Requests a refresh may need with the free service: history of every address it looks at, unspent
   * outputs of the used ones, and the tip. Refused before sending anything when the hourly allowance
   * cannot cover it (the counts are cached, so the real cost is often lower).
   */
  #refreshEstimate(full: boolean): number {
    const usedR = this.#snapshot.nextReceiveIndex;
    const usedC = this.#snapshot.nextChangeIndex;
    const scan = full ? usedR + usedC + 2 * GAP_LIMIT : usedR + usedC + FREE_RECEIVE_GAP + FREE_CHANGE_GAP;
    // A wallet that needs more than an hour's allowance cannot refresh with the free service; asking for at
    // most 100 lets it start, and it stops with RATE_LIMITED when the allowance runs out.
    return Math.min(scan + usedR + usedC + 1, 100);
  }

  /* ------------------------------------------------------------ setup */

  async init(): Promise<{ hasVault: boolean; settings: Settings; watchOnly: boolean }> {
    const raw = await this.#d.store.get(STORE_KEYS.settings);
    // 0.16.0: a device with no wallet of any kind starts on mainnet; with a wallet, missing or unreadable
    // settings mean testnet, the default of every earlier version (a wallet never changes network by itself).
    let anyWallet = false;
    for (const k of [STORE_KEYS.vault, STORE_KEYS.watch, STORE_KEYS.ledger]) if ((await this.#d.store.get(k)) !== undefined) anyWallet = true;
    const fallback = anyWallet ? defaultSettings() : newDeviceSettings();
    this.#settings = fallback;
    if (raw) {
      try {
        const c = validateSettings(JSON.parse(raw));
        this.#settings = c.ok ? c.settings : fallback;
      } catch {
        this.#settings = fallback;
      }
    }
    const env = await this.#d.store.get(STORE_KEYS.vault);
    this.#hasVault = env !== undefined;
    this.#lockMethod = env === undefined ? undefined : readMethod(env);
    this.#backupPending = env !== undefined && readPending(env);
    this.#watchInfo = undefined;
    const w = await this.#d.store.get(STORE_KEYS.watch);
    if (w && !this.#hasVault) {
      try {
        this.#watchInfo = parseWatchOnly(w);
      } catch {
        this.#watchInfo = undefined;
      }
    }
    this.#ledgerInfo = undefined;
    const l = await this.#d.store.get(STORE_KEYS.ledger);
    if (l && !this.#hasVault && !this.#watchInfo) {
      try {
        this.#ledgerInfo = parseLedgerAccount(l);
      } catch {
        this.#ledgerInfo = undefined;
      }
    }
    this.#health = this.#freshHealth();
    return { hasVault: this.#hasVault, settings: this.settings, watchOnly: this.hasWatchOnly };
  }

  get settings(): Settings {
    return structuredClone(this.#settings);
  }

  get hasVault(): boolean {
    return this.#hasVault;
  }

  /** How the stored vault is unlocked (0.5.0): 'pin' or 'passphrase'. Undefined without a vault. */
  get lockMethod(): VaultMethod | undefined {
    return this.#hasVault ? (this.#lockMethod ?? 'passphrase') : undefined;
  }

  /**
   * 0.7.0: true while the recovery phrase of a newly created wallet has not been backed up (the
   * check after "Back up your wallet" has not passed). Read from the vault itself: such a vault
   * holds the phrase entropy inside its ciphertext (vault.ts payload 0x02), which also makes it
   * longer. Wallets restored from a phrase, and every wallet made before 0.7.0, are backed up.
   */
  get backupPending(): boolean {
    return this.#hasVault && this.#backupPending;
  }

  /**
   * 0.7.0: on mainnet, a wallet whose backup is not done shows no receive address, so that real
   * coins cannot arrive in a wallet whose phrase exists nowhere else. Testnet works as before.
   */
  get receiveBlocked(): boolean {
    return this.backupPending && this.#settings.network === 'mainnet';
  }

  /** State of the PIN attempt limiter (PIN vaults only; passphrase vaults always report no wait). */
  async unlockLimit(): Promise<LimiterStatus> {
    if (this.lockMethod !== 'pin') return { failures: 0, waitMs: 0, freeLeft: Infinity };
    return this.#limiter.status();
  }

  /**
   * An account without secrets is set up on this device: a watch-only account, or (0.8.0) a Ledger
   * account. Both open without a PIN.
   */
  get hasWatchOnly(): boolean {
    return this.#watchInfo !== undefined || this.#ledgerInfo !== undefined;
  }

  /** Open in watch-only mode: addresses and balance, no keys, no device. */
  get watchOnly(): boolean {
    return this.#view !== undefined && this.#node === undefined && this.#ledgerInfo === undefined;
  }

  /** 0.8.0: a Ledger account is set up on this device. */
  get hasLedger(): boolean {
    return this.#ledgerInfo !== undefined;
  }

  /** 0.8.0: the open account is a Ledger account: it signs on the device. */
  get hardware(): boolean {
    return this.#view !== undefined && this.#node === undefined && this.#ledgerInfo !== undefined;
  }

  /** 0.8.0: the stored Ledger account (public data). */
  get ledgerAccount(): LedgerAccountInfo | undefined {
    return this.#ledgerInfo ? { ...this.#ledgerInfo } : undefined;
  }

  get network(): Network {
    return coreNetwork(this.#settings.network);
  }

  /** The account is open (unlocked with keys, or opened watch-only). */
  get unlocked(): boolean {
    return this.#view !== undefined;
  }

  /** Keys are in memory: the wallet can sign. */
  get canSign(): boolean {
    return this.#node !== undefined;
  }

  async saveSettings(next: Settings): Promise<void> {
    const c = validateSettings(next);
    if (!c.ok) throw new WalletError('BAD_STATE', c.reason);
    const networkChanged = c.settings.network !== this.#settings.network;
    const endpointsChanged = JSON.stringify(c.settings.endpoints) !== JSON.stringify(this.#settings.endpoints) || JSON.stringify(c.settings.quorum) !== JSON.stringify(this.#settings.quorum);
    await this.#d.store.set(STORE_KEYS.settings, JSON.stringify(c.settings));
    this.#settings = c.settings;
    if (endpointsChanged || networkChanged || !c.settings.verifyConfirmations) {
      this.#stopVerify();
      this.#snapshot = { ...this.#snapshot, verification: {}, verifyActive: false, balance: computeBalance(this.#utxos, this.#outbox?.reserved() ?? new Set()) };
      this.#emit();
    } else if (this.#snapshot.history.length > 0 && this.#view) {
      this.#ensureVerify()?.update(this.#snapshot.history, new Set(this.#utxos.map((u) => u.txid)));
      this.#snapshot = { ...this.#snapshot, verifyActive: this.#verify !== undefined };
    }
    if (endpointsChanged || networkChanged) {
      this.#dropBackend();
      this.#health = this.#freshHealth();
      this.#snapshot = { ...this.#snapshot, endpoints: this.#healthList(), status: this.#snapshot.status === 'ready' ? 'idle' : this.#snapshot.status };
      delete this.#snapshot.problem;
    }
    if (networkChanged) this.lock();
  }

  #freshHealth(): EndpointHealth[] {
    return this.#settings.endpoints[this.#settings.network].map((url, i) => ({ url, label: endpointLabel(i), state: 'unknown' as const }));
  }

  #healthList(): EndpointHealth[] {
    return this.#health.map((h) => ({ ...h }));
  }

  #setHealth(i: number, patch: Partial<EndpointHealth>): void {
    const h = this.#health[i];
    if (!h) return;
    Object.assign(h, patch);
    if (patch.state === 'ok') delete h.lastError;
    this.#snapshot = { ...this.#snapshot, endpoints: this.#healthList() };
    this.#emit();
  }

  #makeMembers(urls: readonly string[], quorum: number): { members: Member[]; combined: ChainBackend } {
    if (this.#d.backendFactory) {
      const combined = this.#d.backendFactory(urls, quorum);
      return { members: [{ url: urls.join(', '), label: t('checksrc.yourServers'), backend: combined, verified: false }], combined };
    }
    const members = urls.map((url, i) => ({ url, label: endpointLabel(i), backend: this.#d.endpointFactory(url, i), verified: false }));
    return { members, combined: combineEndpoints(members.map((m) => m.backend), quorum, this.#settings.network) };
  }

  /**
   * Checks the servers before they are saved: each must report this wallet's network (genesis
   * block hash), then the tip height is read. Returns the tip height. Throws WalletError
   * WRONG_NETWORK_ENDPOINT naming the server that is on another network.
   */
  async testEndpoints(urls: string[], quorum: number): Promise<number> {
    const { members, combined } = this.#makeMembers(urls, quorum);
    await this.#checkMembers(members, undefined, false);
    return combined.getTipHeight();
  }

  /**
   * Network check of each member. Wrong network or no way to tell: refused (throws). A member that
   * cannot be reached is left unverified (checked again next time); if none can be reached the
   * first connection error is thrown.
   */
  async #checkMembers(members: Member[], signal: AbortSignal | undefined, record: boolean): Promise<void> {
    const expected: WalletNetwork = this.#settings.network;
    let reached = 0;
    let firstError: unknown;
    for (const [i, m] of members.entries()) {
      if (m.verified) {
        reached++;
        continue;
      }
      try {
        await assertNetwork(m.backend, expected, signal ? { signal } : {});
        m.verified = true;
        reached++;
        if (record) this.#setHealth(i, { state: 'ok', network: expected, lastOk: Date.now() });
      } catch (e) {
        const be = e instanceof BackendError ? e : undefined;
        const name = m.label.charAt(0).toUpperCase() + m.label.slice(1);
        if (be?.code === 'WRONG_NETWORK') {
          const actual = be.actualNetwork ?? t('err.anotherNetwork');
          const msg = t('wallet.servesButThisWallet', { name, url: m.url, v: actual === 'unknown' ? t('wallet.anUnknownNetwork') : actual, expected });
          if (record) this.#setHealth(i, { state: 'wrong-network', network: actual, lastError: msg });
          throw new WalletError('WRONG_NETWORK_ENDPOINT', msg, e);
        }
        if (be?.code === 'UNSUPPORTED') {
          const msg = t('wallet.cannotSayWhichNetwork', { name, url: m.url });
          if (record) this.#setHealth(i, { state: 'wrong-network', lastError: msg });
          throw new WalletError('WRONG_NETWORK_ENDPOINT', msg, e);
        }
        if (record) this.#setHealth(i, { state: 'error', lastError: userMessage(e) });
        firstError ??= e;
      }
    }
    if (reached === 0 && firstError !== undefined) throw firstError;
  }

  /* ------------------------------------------------------------ vault */

  /**
   * Creates (or restores) the wallet from a phrase and encrypts it with the passphrase, or (0.5.0,
   * method 'pin') with a 6-digit PIN. Leaves it unlocked.
   */
  async createFromPhrase(phrase: string, passphrase: string, method: VaultMethod = 'passphrase', opts: { backupLater?: boolean; fresh?: boolean } = {}): Promise<void> {
    if (this.#hasVault) throw new WalletError('BAD_STATE', t('wallet.aWalletAlreadyExists'));
    if (!validateMnemonic(phrase)) throw new WalletError('BAD_STATE', t('wallet.thatRecoveryPhraseIs'));
    checkNewSecret(passphrase, method);
    const seed = await mnemonicToSeed(phrase);
    // 0.7.0 "back up later": the phrase entropy goes into the encrypted vault (never anywhere else)
    // until the backup check passes.
    const entropy = opts.backupLater ? mnemonicToEntropy(phrase) : undefined;
    try {
      const env = await this.#sealSeed(seed, passphrase, method, entropy);
      await this.#keepNetwork();
      await this.#d.store.set(STORE_KEYS.vault, env);
      this.#lockMethod = method;
      this.#backupPending = entropy !== undefined;
      await this.#limiter.success();
      // A wallet with keys replaces a watch-only setup on this device.
      await this.#d.store.delete(STORE_KEYS.watch);
      this.#watchInfo = undefined;
      this.#hasVault = true;
      // 0.10.0: a phrase made on this device has no history anywhere: no full scan is needed with the free service.
      if (opts.fresh) for (const n of ['testnet', 'mainnet'] as const) await this.#d.store.set(STORE_KEYS.freeScan(n), String(Date.now()));
      await this.#open(seed);
    } finally {
      wipe(seed);
      if (entropy) wipe(entropy);
    }
  }

  /**
   * 0.16.0: before the first wallet of this device is written, the network it is made on is saved, so it
   * opens on the same network later (with a wallet, missing settings would read as testnet).
   */
  async #keepNetwork(): Promise<void> {
    if ((await this.#d.store.get(STORE_KEYS.settings)) === undefined) await this.#d.store.set(STORE_KEYS.settings, JSON.stringify(this.#settings));
  }

  /** Encrypts the seed (and, 0.7.0, the phrase entropy) with a new secret and checks the result decrypts to the same bytes. */
  async #sealSeed(seed: Uint8Array, secret: string, method: VaultMethod, entropy?: Uint8Array): Promise<string> {
    const env = await encryptSeed(seed, secret, this.#d.vault, method, entropy);
    // Round-trip check before trusting the stored copy.
    const back = await decryptVault(env, secret, this.#d.vault);
    const eq = (a: Uint8Array | undefined, b: Uint8Array | undefined): boolean => (a === undefined || b === undefined ? a === b : a.length === b.length && a.every((x, i) => x === b[i]));
    const same = eq(back.seed, seed) && eq(back.entropy, entropy);
    wipe(back.seed);
    if (back.entropy) wipe(back.entropy);
    if (!same) throw new WalletError('INTERNAL', t('wallet.encryptionSelfCheckFailed'));
    return env;
  }

  /**
   * Decrypts the stored seed with the current secret. Passphrase vaults: the in-page growing delay
   * of 0.1-0.4, unchanged. PIN vaults (0.5.0): the stored attempt limiter (5 free tries, then
   * 1 min, 5 min, 30 min, 2 h); throws WalletError LOCKED_OUT while a wait runs.
   */
  async #openSeed(secret: string): Promise<Uint8Array> {
    const c = await this.#openVault(secret);
    if (c.entropy) wipe(c.entropy);
    return c.seed;
  }

  /** #openSeed with the whole vault contents (0.7.0: the phrase entropy of a wallet not backed up yet). */
  async #openVault(secret: string): Promise<VaultContents> {
    const env = await this.#d.store.get(STORE_KEYS.vault);
    if (!env) throw new WalletError('BAD_STATE', t('wallet.thereIsNoWallet'));
    if (readMethod(env) === 'pin') {
      try {
        await this.#limiter.begin();
      } catch (e) {
        if (e instanceof LimiterWait) throw new LockedOutError(e.waitMs, e.message);
        throw e;
      }
      // Counted as a failure until the PIN is proved right (a reload mid-check gives no free try).
      const c = await decryptVault(env, secret, this.#d.vault);
      await this.#limiter.success();
      return c;
    }
    // A growing delay after failed attempts. This only slows typing at this screen; someone with a
    // copy of the stored data can guess offline, which is why the KDF and passphrase length matter.
    if (this.#failures > 2) await this.#d.sleep(Math.min(30_000, 1000 * 2 ** (this.#failures - 3)));
    let c: VaultContents;
    try {
      c = await decryptVault(env, secret, this.#d.vault);
    } catch (e) {
      this.#failures++;
      throw e;
    }
    this.#failures = 0;
    return c;
  }

  /**
   * Decrypts the vault. Throws VaultError UNLOCK_FAILED for a wrong passphrase or PIN, or damaged
   * data (same error); WalletError LOCKED_OUT while the PIN attempt limiter makes you wait.
   */
  async unlock(passphrase: string): Promise<void> {
    const seed = await this.#openSeed(passphrase);
    try {
      await this.#open(seed);
    } finally {
      wipe(seed);
    }
  }

  /** 0.5.0: checks the current PIN or passphrase (PIN through the attempt limiter) without changing anything. */
  async verifyLock(secret: string): Promise<void> {
    if (!this.#hasVault || !this.canSign) throw new WalletError('LOCKED', t('wallet.unlockTheWalletFirst'));
    wipe(await this.#openSeed(secret));
  }

  /**
   * 0.5.0: changes how the vault is locked (change the PIN, switch PIN <-> passphrase, change the
   * passphrase). The current secret is checked first (through the limiter for a PIN), then the
   * seed is encrypted again with the new secret, checked, and stored in place of the old vault.
   * Keys in memory are not touched; the wallet stays as it was (unlocked).
   */
  async changeLock(current: string, next: string, method: VaultMethod): Promise<void> {
    if (!this.#hasVault || !this.canSign) throw new WalletError('LOCKED', t('wallet.unlockTheWalletFirst'));
    checkNewSecret(next, method);
    const { seed, entropy } = await this.#openVault(current);
    try {
      // 0.7.0: a wallet that is not backed up yet keeps its phrase through a change of PIN or password.
      const env = await this.#sealSeed(seed, next, method, entropy);
      await this.#d.store.set(STORE_KEYS.vault, env);
      this.#lockMethod = method;
      await this.#limiter.success();
    } finally {
      wipe(seed);
      if (entropy) wipe(entropy);
    }
  }

  /**
   * 0.7.0: the recovery phrase of a wallet whose backup is not done, for the "Back up your wallet"
   * screens. Needs the wallet unlocked AND the PIN or password again (through the attempt limiter
   * for a PIN). The phrase is rebuilt from the entropy in the vault and checked against the seed
   * before it is returned. Returns undefined when the backup is already done (the vault holds no
   * phrase). The words exist only in the returned array: the caller wipes it.
   */
  async revealPhrase(secret: string): Promise<string[] | undefined> {
    if (!this.#hasVault || !this.canSign) throw new WalletError('LOCKED', t('wallet.unlockTheWalletFirst'));
    const { seed, entropy } = await this.#openVault(secret);
    try {
      if (!entropy) {
        this.#backupPending = false;
        return undefined;
      }
      const phrase = entropyToMnemonic(entropy);
      const check = await mnemonicToSeed(phrase);
      const same = check.length === seed.length && check.every((b, i) => b === seed[i]);
      wipe(check);
      if (!same) throw new WalletError('INTERNAL', t('wallet.theStoredRecoveryPhrase'));
      return phrase.split(' ');
    } finally {
      wipe(seed);
      if (entropy) wipe(entropy);
    }
  }

  /**
   * 0.7.0: finishes the backup. The check is enforced here, not only on screen: `answers` must be
   * the words at `positions` (QUIZ_QUESTIONS distinct positions) of the phrase in the vault. Only
   * then is the vault rewritten without the phrase (vault.ts resealWithoutPhrase: same key, fresh
   * nonce, self-checked) and the wallet counts as backed up. Wrong answers change nothing.
   */
  async completeBackup(secret: string, positions: readonly number[], answers: readonly string[]): Promise<void> {
    if (!this.#hasVault || !this.canSign) throw new WalletError('LOCKED', t('wallet.unlockTheWalletFirst'));
    const words = await this.revealPhrase(secret);
    if (!words) return;
    try {
      const distinct = new Set(positions);
      if (positions.length !== QUIZ_QUESTIONS || distinct.size !== positions.length || positions.some((p) => !Number.isInteger(p) || p < 0 || p >= words.length)) {
        throw new WalletError('BAD_STATE', t('wallet.theBackupCheckIs'));
      }
      if (!checkQuiz(words, positions, answers).ok) throw new WalletError('BAD_STATE', t('wallet.thoseWordsDoNot'));
    } finally {
      words.fill('');
    }
    const env = await this.#d.store.get(STORE_KEYS.vault);
    if (!env) throw new WalletError('BAD_STATE', t('wallet.thereIsNoWallet'));
    const next = await resealWithoutPhrase(env, secret, this.#d.vault);
    await this.#d.store.set(STORE_KEYS.vault, next);
    this.#backupPending = false;
  }

  /**
   * 0.5.0: checks a community server before it is offered: reachable, answers within `timeoutMs`,
   * and on this wallet's network (genesis block hash, the same check as for your own servers).
   * Only the genesis-block and tip-height routes are asked; no address is sent. Nothing is saved.
   */
  async probeServer(url: string, timeoutMs = 8000): Promise<ProbeResult> {
    const c = validateEndpointUrl(url);
    if (!c.ok) return { state: 'offline', message: c.reason };
    const backend = this.#d.backendFactory ? this.#d.backendFactory([c.url], 1) : this.#d.endpointFactory(c.url, 0);
    const abort = new AbortController();
    const t0 = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => {
        abort.abort();
        resolve('timeout');
      }, timeoutMs);
    });
    const expected = this.#settings.network;
    const run = (async (): Promise<ProbeResult> => {
      await assertNetwork(backend, expected, { signal: abort.signal });
      const tip = await backend.getTipHeight({ signal: abort.signal });
      return { state: 'online', tip, ms: Date.now() - t0 };
    })().catch((e: unknown): ProbeResult => {
      const be = e instanceof BackendError ? e : undefined;
      if (be?.code === 'WRONG_NETWORK') return { state: 'wrong-network', ...(be.actualNetwork ? { network: be.actualNetwork } : {}) };
      if (be?.code === 'UNSUPPORTED') return { state: 'wrong-network' };
      if (abort.signal.aborted || be?.code === 'TIMEOUT') return { state: 'timeout' };
      return { state: 'offline', message: userMessage(e) };
    });
    try {
      const r = await Promise.race([run, timeout]);
      return r === 'timeout' ? { state: 'timeout' } : r;
    } finally {
      clearTimeout(timer);
    }
  }

  async #open(seed: Uint8Array): Promise<void> {
    this.lock();
    const node = accountFromSeed(seed, this.network);
    this.#node = node;
    await this.#openView(AccountView.fromAccountNode(node));
  }

  async #openView(view: AccountView, meta0?: { receive: number; change: number }): Promise<void> {
    this.#view = view;
    this.#outbox = await Outbox.open(this.#d.store, this.#settings.network);
    const stored = await this.#readMeta();
    const meta = meta0 ? { receive: Math.max(stored.receive, meta0.receive), change: Math.max(stored.change, meta0.change) } : stored;
    this.#health = this.#freshHealth();
    this.#snapshot = { ...emptySnapshot(), nextReceiveIndex: meta.receive, nextChangeIndex: meta.change, outbox: [...this.#outbox.list()], endpoints: this.#healthList() };
    const seen = this.#lastSeen;
    if (seen && seen.key === `${this.#settings.network}|${view.xpub}`) {
      this.#snapshot = { ...this.#snapshot, balance: { ...seen.balance, spendable: 0n }, history: seen.history, asOf: seen.at, ...(seen.tip !== undefined ? { tip: seen.tip } : {}) };
    }
    this.#lastSeen = undefined;
    this.#receiveOffset = 0;
    for (const e of this.#outbox.list()) if (e.state === 'sent') this.#track(e.txid);
    this.#emit();
  }

  /* ------------------------------------------------------------ watch-only */

  /** Sets up this device as a watch-only wallet from a watch-only file. Only when no wallet with keys exists. */
  async setupWatchOnly(text: string): Promise<WatchOnlyInfo> {
    if (this.#hasVault) throw new WalletError('BAD_STATE', t('wallet.thisDeviceAlreadyHas4'));
    if (this.#ledgerInfo) throw new WalletError('BAD_STATE', t('wallet.thisDeviceAlreadyHas3'));
    const info = parseWatchOnly(text);
    if (info.network !== this.#settings.network) {
      throw new WalletError('FILE', t('wallet.thisWatchOnlyFile', { network: info.network, network2: this.#settings.network, v: info.network === 'mainnet' ? t('wallet.turnOnMainnetFirst') : t('wallet.switchBackToTestnet') }));
    }
    // Stored as the canonical file text, so init() re-checks it with the same reader.
    await this.#keepNetwork();
    await this.#d.store.set(STORE_KEYS.watch, exportWatchOnly(new AccountView(info.xpub, coreNetwork(info.network)), info.network, info.receiveIndex, info.changeIndex));
    this.#watchInfo = info;
    await this.openWatchOnly();
    return info;
  }

  /** Opens the stored watch-only account, or (0.8.0) the Ledger account (no passphrase: they hold no secret). */
  async openWatchOnly(): Promise<void> {
    const led = this.#ledgerInfo;
    if (led) {
      if (led.network !== this.#settings.network) throw new WalletError('BAD_STATE', t('wallet.theLedgerAccountIs', { network: led.network }));
      this.lock();
      await this.#openView(new AccountView(led.xpub, coreNetwork(led.network), led.path), { receive: led.receiveIndex, change: led.changeIndex });
      return;
    }
    const info = this.#watchInfo;
    if (!info) throw new WalletError('BAD_STATE', t('wallet.thereIsNoWatch'));
    if (info.network !== this.#settings.network) throw new WalletError('BAD_STATE', t('wallet.theWatchOnlyWallet', { network: info.network }));
    this.lock();
    await this.#openView(new AccountView(info.xpub, coreNetwork(info.network)), { receive: info.receiveIndex, change: info.changeIndex });
  }

  /**
   * 0.8.0, beta: sets up a Ledger account from the account key the device gave (DogecoinLedger
   * getAccount, which already cross-checked it). Only when "Hardware wallet (beta)" is on and the
   * device has no other wallet. Stores public data only.
   */
  async setupLedger(account: { xpub: string; path: string }, app: string): Promise<void> {
    if (!this.#settings.hardwareWallet) throw new WalletError('BAD_STATE', t('wallet.turnOnHardwareWallet'));
    if (this.#hasVault) throw new WalletError('BAD_STATE', t('wallet.thisDeviceAlreadyHas2'));
    if (this.#watchInfo) throw new WalletError('BAD_STATE', t('wallet.thisDeviceAlreadyHas'));
    if (this.#ledgerInfo) throw new WalletError('BAD_STATE', t('wallet.aLedgerAccountIs'));
    if (account.path !== LEDGER_ACCOUNT_PATH) throw new WalletError('BAD_STATE', t('wallet.unexpectedLedgerAccountPath'));
    const info: LedgerAccountInfo = { network: this.#settings.network, xpub: account.xpub, path: account.path, app: String(app).slice(0, 60), receiveIndex: 0, changeIndex: 0 };
    const text = serializeLedgerAccount(info);
    parseLedgerAccount(text); // the same reader as at start-up
    await this.#keepNetwork();
    await this.#d.store.set(STORE_KEYS.ledger, text);
    this.#ledgerInfo = info;
    await this.openWatchOnly();
  }

  /** 0.8.0: the account path of the open account (m/44'/3'/0' for a Ledger account on any network). */
  get accountPath(): string {
    return this.#requireView().path;
  }

  /** The watch-only file for this account: public information only. */
  exportWatchOnly(): string {
    const view = this.#requireView();
    if (view.path !== accountPath(this.network)) throw new WalletError('FILE', t('wallet.aWatchOnlyFile', { accountPath: accountPath(this.network), path: view.path, name: this.network.name }));
    return exportWatchOnly(view, this.#settings.network, this.#snapshot.nextReceiveIndex, this.#snapshot.nextChangeIndex);
  }

  /* ------------------------------------------------------------ lock */

  #dropBackend(): void {
    this.#stopHealth();
    this.#backend = undefined;
    this.#members = [];
    this.#fees = undefined;
  }

  #stopHealth(): void {
    for (const stop of this.#healthWatchers.splice(0)) stop();
    this.#healthAddress = undefined;
  }

  /** Wipes keys from memory and forgets all derived and fetched data. Safe to call any time. */
  lock(): void {
    const wasUnlocked = this.#view !== undefined;
    // 0.12.0: remember (in memory only, never stored) what the last refresh showed, so the same account
    // shows it "as of" right after the next unlock while the fresh refresh runs.
    const sn = this.#snapshot;
    if (this.#view && sn.updatedAt !== undefined && !sn.problem) {
      this.#lastSeen = { key: `${this.#settings.network}|${this.#view.xpub}`, at: sn.updatedAt, balance: sn.balance, history: sn.history, ...(sn.tip !== undefined ? { tip: sn.tip } : {}) };
    }
    this.#abort?.abort();
    this.#abort = undefined;
    this.#refreshing = undefined;
    if (this.#refreshTimer) clearTimeout(this.#refreshTimer);
    this.#refreshTimer = undefined;
    this.#stopHealth();
    this.#stopVerify();
    for (const stop of this.#trackers.values()) stop();
    this.#trackers.clear();
    this.#tracking.clear();
    this.#node?.wipe();
    this.#node = undefined;
    this.#view = undefined;
    this.#outbox = undefined;
    this.#raw.clear();
    this.#utxos = [];
    this.#ownCache = undefined;
    this.#fees = undefined;
    this.#snapshot = emptySnapshot();
    if (wasUnlocked) for (const l of this.#lockListeners) l();
  }

  onLock(l: () => void): () => void {
    this.#lockListeners.add(l);
    return () => this.#lockListeners.delete(l);
  }

  /** Deletes everything this wallet stored on this device. */
  async wipe(): Promise<void> {
    this.lock();
    this.#lastSeen = undefined;
    await wipeStore(this.#d.store);
    this.#hasVault = false;
    this.#backupPending = false;
    this.#lockMethod = undefined;
    this.#watchInfo = undefined;
    this.#ledgerInfo = undefined;
    this.#settings = newDeviceSettings();
    this.#dropBackend();
  }

  /* ------------------------------------------------------------ data */

  #requireView(): AccountView {
    if (!this.#view) throw new WalletError('LOCKED', t('wallet.theWalletIsLocked'));
    return this.#view;
  }

  get account(): AccountView {
    return this.#requireView();
  }

  get snapshot(): Snapshot {
    return this.#snapshot;
  }

  subscribe(l: (s: Snapshot) => void): () => void {
    this.#listeners.add(l);
    return () => this.#listeners.delete(l);
  }

  #emit(): void {
    for (const l of [...this.#listeners]) l(this.#snapshot);
  }

  backend(): ChainBackend {
    if (!this.#backend) {
      const urls = this.#settings.endpoints[this.#settings.network];
      if (urls.length === 0) throw new WalletError('NO_ENDPOINT', t('wallet.noServerIsConnected'));
      const { members, combined } = this.#makeMembers(urls, this.#settings.quorum[this.#settings.network]);
      this.#members = members;
      this.#backend = combined;
    }
    return this.#backend;
  }

  async #readMeta(): Promise<{ receive: number; change: number }> {
    const raw = await this.#d.store.get(STORE_KEYS.meta(this.#settings.network));
    try {
      const m = raw ? (JSON.parse(raw) as { receive?: unknown; change?: unknown }) : {};
      const ok = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) < 100_000 ? (v as number) : 0);
      return { receive: ok(m.receive), change: ok(m.change) };
    } catch {
      return { receive: 0, change: 0 };
    }
  }

  #rawFetchCount = 0;

  async #rawTx(txid: string, signal?: AbortSignal): Promise<string> {
    const hit = this.#raw.get(txid);
    if (hit) return hit;
    this.#rawFetchCount++;
    const hex = await this.backend().getRawTransaction(txid, signal ? { signal } : {});
    if (hex === null) throw new WalletError('ENDPOINT', t('wallet.theServerDoesNot'));
    // The backend already checked sha256d(hex) == txid; check again with core's decoder.
    if (getTxid(decodeTransaction(hex)) !== txid.toLowerCase()) throw new WalletError('ENDPOINT', t('wallet.theServerReturnedThe'));
    this.#raw.set(txid, hex);
    return hex;
  }

  /**
   * 0.10.0: the previous transaction of a coin about to be spent. With the free public service it is
   * fetched again from Blockchair (an indexer independent of BlockCypher) when Blockchair can be asked;
   * either copy must hash to the txid and is checked again with core's decoder. Otherwise as #rawTx.
   */
  async #rawTxForSend(txid: string): Promise<string> {
    const pub = this.#publicBackend();
    if (!pub) return this.#rawTx(txid);
    const id = txid.toLowerCase();
    if (this.#raw.has(id) && pub.independentlySeen(id)) return this.#raw.get(id)!;
    const hex = await pub.crossFetchRawTransaction(id);
    if (hex === null) throw new WalletError('ENDPOINT', t('wallet.theServerDoesNot'));
    if (getTxid(decodeTransaction(hex)) !== id) throw new WalletError('ENDPOINT', t('wallet.theServerReturnedThe'));
    const prev = this.#raw.get(id);
    if (prev !== undefined && prev !== hex) throw new WalletError('ENDPOINT', t('wallet.twoCopiesOfA'));
    this.#raw.set(id, hex);
    return hex;
  }

  /** Scans addresses, fetches history and UTXOs, verifies them, and updates the snapshot. */
  refresh(): Promise<Snapshot> {
    if (this.#refreshing) return this.#refreshing;
    const view = this.#requireView();
    const abort = new AbortController();
    this.#abort = abort;
    this.#snapshot = { ...this.#snapshot, status: 'loading' };
    this.#emit();
    const run = async (): Promise<Snapshot> => {
      const signal = abort.signal;
      const backend = this.backend();
      // 0.10.0: with the free public service, a small gap after one full scan, one request per address,
      // and nothing is sent when the hourly allowance cannot cover the refresh.
      const pub = this.#publicBackend();
      const full = pub ? !(await this.#fullScanDone()) : true;
      const before = pub ? pub.sent() : undefined;
      if (pub) {
        const need = this.#refreshEstimate(full);
        // 0.17.0: any of the free services that read may cover it (the pool moves on when one is used up).
        if (!pub.canAfford(need)) throw new BackendError('RATE_LIMITED', t('wallet.theFreeServiceS', { need }), { retryAt: pub.whenFits(need) });
      }
      // Network first: nothing from a server on another network is used.
      await this.#checkMembers(this.#members, signal, true);
      this.#rawFetchCount = 0;
      const gap = (chain: 0 | 1): { gapLimit?: number; historyLimit?: number; concurrency?: number } =>
        pub ? { gapLimit: full ? GAP_LIMIT : chain === 0 ? FREE_RECEIVE_GAP : FREE_CHANGE_GAP, historyLimit: FREE_HISTORY_LIMIT, concurrency: 3 } : {};
      const tip = await backend.getTipHeight({ signal });
      const [ext, int] = await Promise.all([
        scanChain({ backend, account: view, chain: 0, signal, ...gap(0) }),
        scanChain({ backend, account: view, chain: 1, signal, ...gap(1) }),
      ]);
      const all = [...ext.addresses, ...int.addresses];
      const listed = new Map<string, (typeof all)[number]['txs'][number]>();
      for (const a of all) for (const tq of a.txs) if (!listed.has(tq.txid)) listed.set(tq.txid, tq);
      const txids = [...listed.keys()];
      // History straight from the listing when it carries inputs and output scripts (backends 0.2);
      // otherwise fall back to the raw transaction.
      const records: TxRecord[] = await mapLimit(txids, 4, async (id) => {
        const tq = listed.get(id)!;
        const shape = shapeFromBackendTx(tq);
        if (shape) return { txid: id, status: tq.status, ...shape };
        return { txid: id, status: tq.status, ...shapeFromCoreTx(decodeTransaction(await this.#rawTx(id, signal))) };
      });
      const used = all.filter((a) => a.used);
      const utxoLists = await mapLimit(used, 4, async (a) => ({ address: a as DerivedAddress, utxos: (await backend.getAddressUtxos(a.address, { signal })) as BackendUtxo[] }));
      // Coins we hold are ALWAYS checked against their full previous transaction.
      for (const l of utxoLists) for (const u of l.utxos) if (!this.#raw.has(u.txid)) await this.#rawTx(u.txid, signal).catch(() => undefined);
      const check = verifyUtxos(utxoLists, (id) => this.#raw.get(id));
      if (signal.aborted || this.#view !== view) throw new WalletError('LOCKED', t('wallet.theWalletWasLocked'));
      const statusByTxid = new Map<string, TxStatus>(txids.map((id) => [id, listed.get(id)!.status]));
      const history = reduceHistory({
        records,
        ourScripts: new Set(all.map((a) => a.scriptHex)),
        tip,
        network: this.network,
        previous: this.#snapshot.history,
      });
      const outbox = this.#outbox!;
      for (const e of outbox.list()) {
        if (statusByTxid.has(e.txid) && e.state !== 'sent') await outbox.update(e.txid, { state: 'sent' });
      }
      await outbox.settle(new Set(history.filter((h) => h.confirmed && h.confirmations >= 1).map((h) => h.txid)));
      this.#utxos = check.good;
      const meta = { receive: ext.nextUnused, change: int.nextUnused };
      await this.#d.store.set(STORE_KEYS.meta(this.#settings.network), JSON.stringify(meta));
      if (pub && full) await this.#d.store.set(STORE_KEYS.freeScan(this.#settings.network), String(Date.now()));
      if (this.#receiveOffset > 0 && ext.nextUnused > this.#snapshot.nextReceiveIndex) this.#receiveOffset = 0;
      this.#ownCache = undefined;
      if (this.#members.length === 1) this.#setHealth(0, { state: 'ok', lastOk: Date.now() });
      this.#snapshot = {
        ...this.#snapshot,
        status: 'ready',
        updatedAt: Date.now(),
        tip,
        balance: computeBalance(check.good, outbox.reserved(), this.#failed()),
        history,
        receiveAddresses: ext.addresses,
        nextReceiveIndex: meta.receive,
        nextChangeIndex: meta.change,
        rejectedUtxos: check.bad.length,
        outbox: [...outbox.list()],
        endpoints: this.#healthList(),
        tracking: this.#trackingRecord(),
        rawFetches: this.#rawFetchCount,
        ...(pub && before ? { serviceRequests: requestsSince(pub, before) } : {}),
      };
      if (!pub) delete this.#snapshot.serviceRequests;
      delete this.#snapshot.asOf;
      delete this.#snapshot.error;
      delete this.#snapshot.problem;
      if (check.bad.length > 0) {
        this.#snapshot.error = t('wallet.theServerReportedCoin', { count: check.bad.length });
      }
      // Check the reported confirmations on this device (in the background, in the worker).
      const verifier = this.#ensureVerify();
      this.#snapshot.verifyActive = verifier !== undefined;
      if (verifier) {
        verifier.update(history, new Set(check.good.map((u) => u.txid)));
        this.#snapshot.verification = verifier.states();
        this.#snapshot.balance = computeBalance(check.good, outbox.reserved(), this.#failed());
      }
      // Follow sent payments by txid until they are deep enough.
      for (const e of outbox.list()) if (e.state === 'sent') this.#track(e.txid);
      for (const h of history) if ((h.kind === 'send' || h.kind === 'self') && h.confirmations < TRACK_CONFIRMATIONS && h.flag !== 'dropped') this.#track(h.txid);
      this.#startHealth();
      return this.#snapshot;
    };
    const p = run()
      .catch((e: unknown) => {
        if (this.#view !== view) return this.#snapshot;
        const problem = classifyProblem(e);
        this.#snapshot = { ...this.#snapshot, status: 'error', error: problem?.message ?? userMessage(e), endpoints: this.#healthList(), ...(problem ? { problem } : {}) };
        if (!problem) delete this.#snapshot.problem;
        return this.#snapshot;
      })
      .finally(() => {
        if (this.#refreshing === p) this.#refreshing = undefined;
        this.#emit();
      });
    this.#refreshing = p;
    return p;
  }

  /** Refresh soon (debounced), for events from watchers. */
  #scheduleRefresh(ms = 1500): void {
    if (this.#refreshTimer || !this.#view) return;
    this.#refreshTimer = setTimeout(() => {
      this.#refreshTimer = undefined;
      if (this.#view) void this.refresh();
    }, ms);
  }

  /* ------------------------------------------------------------ health */

  /** One address watcher per server on the shown receive address: `poll` = last successful check, `detected` = refresh. */
  #startHealth(): void {
    if (this.#d.healthPollSeconds <= 0 || !this.#view) return;
    const address = this.receiveAddress().address;
    if (this.#healthAddress === address && this.#healthWatchers.length > 0) return;
    this.#stopHealth();
    this.#healthAddress = address;
    for (const [i, m] of this.#members.entries()) {
      const w = watchAddress(m.backend, { address, confirmations: 1, pollSeconds: this.freeService ? Math.max(this.#d.healthPollSeconds, FREE_HEALTH_SECONDS) : this.#d.healthPollSeconds, ...(this.freeService ? { historyLimit: FREE_HISTORY_LIMIT } : {}) });
      w.on('poll', (d) => this.#setHealth(i, { state: 'ok', lastOk: d.at }));
      w.on('error', (e) => this.#setHealth(i, { state: 'error', lastError: userMessage(e.error) }));
      w.on('detected', () => this.#scheduleRefresh());
      w.on('confirmed', () => this.#scheduleRefresh());
      this.#healthWatchers.push(() => w.stop());
    }
  }

  /* ------------------------------------------------------------ sent tracking */

  #trackingRecord(): Record<string, TrackState> {
    return Object.fromEntries([...this.#tracking].map(([k, v]) => [k, { ...v }]));
  }

  #setTrack(txid: string, patch: Partial<TrackState>): void {
    const cur = this.#tracking.get(txid) ?? { txid, phase: 'waiting' as TrackPhase, confirmations: 0 };
    const next = { ...cur, ...patch };
    if (patch.phase && patch.phase !== 'reorged') delete next.reorgReason;
    if (!('error' in patch)) delete next.error;
    this.#tracking.set(txid, next);
    this.#snapshot = { ...this.#snapshot, tracking: this.#trackingRecord() };
    this.#emit();
  }

  /** Follows a sent transaction by txid (watchTransaction). Idempotent. */
  #track(txid: string): void {
    if (this.#d.trackPollSeconds <= 0 || this.#trackers.has(txid) || !this.#view) return;
    let backend: ChainBackend;
    try {
      backend = this.backend();
    } catch {
      return;
    }
    if (!this.#tracking.has(txid)) this.#tracking.set(txid, { txid, phase: 'waiting', confirmations: 0 });
    const w = watchTransaction(backend, { txid, confirmations: TRACK_CONFIRMATIONS, pollSeconds: this.freeService ? Math.max(this.#d.trackPollSeconds, FREE_TRACK_SECONDS) : this.#d.trackPollSeconds });
    w.on('poll', (d) => this.#setTrack(txid, { lastChecked: d.at }));
    w.on('seen', (d) => this.#setTrack(txid, { phase: d.confirmations > 0 ? 'confirmed' : 'pending', confirmations: d.confirmations }));
    w.on('confirmation', (d) => {
      this.#setTrack(txid, { phase: 'confirmed', confirmations: d.confirmations });
      this.#scheduleRefresh();
    });
    w.on('confirmed', (d) => {
      this.#setTrack(txid, { phase: 'confirmed', confirmations: d.confirmations });
      this.#scheduleRefresh();
      stop();
    });
    w.on('reorged', (r) => {
      this.#setTrack(txid, { phase: 'reorged', confirmations: r.confirmations, reorgReason: r.reason });
      this.#scheduleRefresh();
    });
    w.on('error', (e) => this.#setTrack(txid, { error: userMessage(e.error) }));
    const stop = (): void => {
      w.stop();
      this.#trackers.delete(txid);
    };
    this.#trackers.set(txid, stop);
  }

  /** Tracking state of a sent transaction, if it is followed. */
  trackState(txid: string): TrackState | undefined {
    const tq = this.#tracking.get(txid);
    return tq ? { ...tq } : undefined;
  }

  /* ------------------------------------------------------------ receive */

  /** The receive address to show: the first unused one, or a later one after "new address". */
  receiveAddress(): DerivedAddress {
    return this.#requireView().derive(0, this.#snapshot.nextReceiveIndex + this.#receiveOffset);
  }

  /**
   * Moves to the next unused receive address. Stays within the gap limit (20) so that restoring from
   * the phrase always finds payments to every address shown.
   */
  nextReceiveAddress(): { address: DerivedAddress; atLimit: boolean } {
    // 0.10.0: with the free public service only FREE_RECEIVE_GAP addresses past the last used one are checked.
    const limit = this.freeService ? FREE_RECEIVE_GAP : GAP_LIMIT;
    if (this.#receiveOffset < limit - 1) this.#receiveOffset++;
    return { address: this.receiveAddress(), atLimit: this.#receiveOffset >= limit - 1 };
  }

  /** Receive addresses for the list and for message signing: used ones plus the shown fresh one. */
  receiveList(): { address: DerivedAddress; used: boolean; txCount: number }[] {
    const view = this.#requireView();
    const last = this.#snapshot.nextReceiveIndex + this.#receiveOffset;
    const scanned = new Map(this.#snapshot.receiveAddresses.map((a) => [a.index, a]));
    const out: { address: DerivedAddress; used: boolean; txCount: number }[] = [];
    for (let i = 0; i <= last; i++) {
      const s = scanned.get(i);
      out.push({ address: view.derive(0, i), used: s?.used ?? i < this.#snapshot.nextReceiveIndex, txCount: s?.txs.length ?? 0 });
    }
    return out;
  }

  /** This wallet's addresses by scriptPubKey hex (receive and change, up to the next unused + gap). */
  #ownMap(): Map<string, OwnAddress> {
    const view = this.#requireView();
    const maxR = this.#snapshot.nextReceiveIndex + GAP_LIMIT;
    const maxC = this.#snapshot.nextChangeIndex + GAP_LIMIT;
    const key = `${view.xpub}:${maxR}:${maxC}`;
    if (this.#ownCache?.key === key) return this.#ownCache.map;
    const map = new Map<string, OwnAddress>();
    for (let i = 0; i < maxR; i++) {
      const d = view.derive(0, i);
      map.set(d.scriptHex, { chain: 0, index: i, address: d.address });
    }
    for (let i = 0; i < maxC; i++) {
      const d = view.derive(1, i);
      map.set(d.scriptHex, { chain: 1, index: i, address: d.address });
    }
    this.#ownCache = { key, map };
    return map;
  }

  isOwnAddress(address: string): boolean {
    for (const d of this.#ownMap().values()) if (d.address === address) return true;
    return false;
  }

  /** Account extended public key (watch-only export). */
  xpub(): string {
    return this.#requireView().xpub;
  }

  /* ------------------------------------------------------------ send */

  #getKey = (chain: Chain, index: number): Uint8Array => {
    if (!this.#view) throw new WalletError('LOCKED', t('wallet.theWalletIsLocked'));
    if (!this.#node) throw new WalletError('WATCH_ONLY', this.#ledgerInfo ? t('wallet.theKeysOfThis') : t('wallet.thisIsAWatch'));
    return privateKeyFor(this.#node, chain, index);
  };

  /** Coins a new payment may spend right now (confirmed, verified, not reserved). */
  spendable(): WalletUtxo[] {
    if (!this.#outbox) return [];
    return spendableUtxos(this.#utxos, this.#outbox.reserved(), this.#failed());
  }

  /** Why sending is not possible right now, or undefined. */
  sendBlocker(): { code: 'NOT_LOADED' | 'DISAGREEMENT' | 'WRONG_NETWORK_ENDPOINT' | 'NO_ENDPOINT'; message: string } | undefined {
    const s = this.#snapshot;
    if (this.#settings.endpoints[this.#settings.network].length === 0) return { code: 'NO_ENDPOINT', message: t('wallet.theWalletNeedsA') };
    // 0.17.0: the practice network's free fallback reads only; sending needs a community server.
    if (this.freeService && this.#settings.network === 'testnet') return { code: 'NO_ENDPOINT', message: t('free.practiceSendingNeedsA') };
    if (s.problem?.kind === 'disagree') return { code: 'DISAGREEMENT', message: t('wallet.sendingIsBlockedYour', { message: s.problem.message }) };
    if (s.problem?.kind === 'wrong-network') return { code: 'WRONG_NETWORK_ENDPOINT', message: t('wallet.sendingIsBlocked', { message: s.problem.message }) };
    if (s.status !== 'ready' || s.updatedAt === undefined) return { code: 'NOT_LOADED', message: t('wallet.theBalanceIsNot') };
    return undefined;
  }

  /**
   * `opts.device` (0.8.0): for a Ledger account, returns the connected Ledger when it is needed
   * (after "Confirm on your Ledger"). Every guard of the normal path applies unchanged.
   */
  newSendFlow(onChange?: (s: SendState) => void, opts: { device?: () => Promise<DogecoinLedger> } = {}): SendFlow {
    const view = this.#requireView();
    if (!this.#outbox) throw new WalletError('LOCKED', t('wallet.theWalletIsLocked'));
    const hardware = this.hardware;
    return new SendFlow({
      ...(hardware
        ? {
            deviceSigner: async (review: Review, progress: (p: DeviceProgress) => void) => {
              if (!opts.device) throw new WalletError('DEVICE', t('wallet.connectYourLedgerFirst'));
              if (this.#view !== view) throw new WalletError('LOCKED', t('wallet.theWalletWasClosed'));
              let device: DogecoinLedger;
              try {
                device = await opts.device();
              } catch (e) {
                throw deviceError(e);
              }
              return signReviewOnDevice(review, view, device, progress);
            },
          }
        : {}),
      prepareContext: async (): Promise<PrepareContext> => {
        const blocked = this.sendBlocker();
        if (blocked) throw new WalletError(blocked.code === 'NOT_LOADED' ? 'ENDPOINT' : blocked.code === 'DISAGREEMENT' ? 'DISAGREEMENT' : blocked.code, blocked.message);
        const change = view.derive(1, this.#snapshot.nextChangeIndex);
        return {
          network: this.network,
          utxos: spendableUtxos(this.#utxos, this.#outbox!.reserved(), this.#failed()),
          getRawTx: (id) => this.#rawTxForSend(id),
          changeAddress: { address: change.address, chain: 1, index: change.index },
          isOwnAddress: (a) => this.isOwnAddress(a),
        };
      },
      backend: {
        broadcastTransaction: (hex, o) => {
          const blocked = this.sendBlocker();
          if (blocked && blocked.code !== 'NOT_LOADED') throw new WalletError(blocked.code === 'DISAGREEMENT' ? 'DISAGREEMENT' : 'WRONG_NETWORK_ENDPOINT', blocked.message);
          return this.backend().broadcastTransaction(hex, o);
        },
      },
      outbox: this.#outbox,
      getKey: this.#getKey,
      // 0.9.0: change goes to this account's own change chain (re-derived here, not trusted from the review).
      isOwnChange: (address, index) => this.#view === view && index !== undefined && view.derive(1, index).address === address,
      onChange: (s) => {
        if (s.step === 'sent') {
          this.#snapshot = { ...this.#snapshot, outbox: [...(this.#outbox?.list() ?? [])] };
          this.#track(s.txid);
          this.#scheduleRefresh(500);
        }
        onChange?.(s);
      },
    });
  }

  /** Watch-only: the reviewed payment as an unsigned transaction file (version 2) to sign elsewhere. */
  unsignedFileFor(review: Review): { text: string; name: string } {
    const file = createTxFile({
      network: review.network,
      tx: review.built.tx,
      prevouts: review.built.prevouts,
      changeIndex: review.built.changeIndex,
      feeRate: review.feeRate,
      created: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
      requirePrevTx: true,
    });
    const text = serializeTxFile(file);
    return { text, name: `dogejs-tx-unsigned-${review.recipient.slice(0, 8)}.json` };
  }

  async forgetOutbox(txid: string): Promise<void> {
    if (!this.#outbox) throw new WalletError('LOCKED', t('wallet.theWalletIsLocked'));
    await this.#outbox.remove(txid);
    this.#snapshot = { ...this.#snapshot, outbox: [...this.#outbox.list()], balance: computeBalance(this.#utxos, this.#outbox.reserved(), this.#failed()) };
    this.#emit();
  }

  /** Fee estimates from the servers (advisory, cached 5 minutes), or undefined when they have none. */
  async feeEstimates(): Promise<FeeEstimates | undefined> {
    if (this.#fees && Date.now() - this.#fees.at < 300_000) return this.#fees.value;
    let value: FeeEstimates | undefined;
    try {
      value = await this.backend().getFeeEstimates();
      // 0.10.0: the free service has no estimate (its answer is Core's default rate): no hint is shown.
      if (value.source === 'default') value = undefined;
    } catch {
      value = undefined;
    }
    this.#fees = { at: Date.now(), value };
    return value;
  }

  /* ------------------------------------------------------------ transaction files */

  #fileCtx(): TxFileContext {
    const map = this.#ownMap();
    return {
      network: this.network,
      feeRate: DEFAULT_FEE_RATE,
      findOwn: (hex) => map.get(hex.toLowerCase()),
      blockedInput: (txid) => this.blockedReason(txid),
      getRawTx: async (txid) => {
        try {
          return await this.#rawTx(txid);
        } catch {
          return null;
        }
      },
    };
  }

  /** Reads and reviews an imported transaction file (nothing is signed). */
  reviewTxFile(text: string): Promise<TxFileReview> {
    this.#requireView();
    return reviewTxFile(text, this.#fileCtx());
  }

  /** Signs this wallet's inputs of a reviewed file. Returns the version 2 file text. */
  signTxFile(review: TxFileReview): SignedFile {
    this.#requireView();
    if (!this.#node) throw new WalletError('WATCH_ONLY', t('wallet.thisIsAWatch'));
    return signTxFile(review, this.#fileCtx(), this.#getKey);
  }

  /* ------------------------------------------------------------ messages */

  /**
   * 0.8.0: signs a message on the Ledger with the key of receive address `index`. The device's
   * signature is checked (it must verify for the address) before it is returned.
   */
  async signMessageOnDevice(message: string, index: number, device: DogecoinLedger): Promise<{ signature: string; address: string; deviceMessageHash: string }> {
    previewMessage(message);
    if (!this.hardware) throw new WalletError('BAD_STATE', t('wallet.thisIsNotA'));
    const addr = this.#requireView().derive(0, index);
    try {
      const r = await device.signMessage(addr.path, message, this.network);
      if (r.address !== addr.address) throw new WalletError('DEVICE', t('wallet.theLedgerSignedWith'));
      return { signature: r.signature, address: r.address, deviceMessageHash: r.deviceMessageHash };
    } catch (e) {
      throw deviceError(e);
    }
  }

  /** Signs a message with the key of receive address `index`. Works offline. */
  signMessage(message: string, index: number): { signature: string; address: string } {
    previewMessage(message); // validates length / emptiness
    const addr = this.#requireView().derive(0, index);
    const sig = signWithKey(message, this.#getKey(0, index), addr.address);
    return { signature: sig, address: addr.address };
  }
}

/** Result of probing a community server (0.5.0). */
export type ProbeResult =
  | { state: 'online'; tip: number; ms: number }
  | { state: 'timeout' }
  | { state: 'offline'; message: string }
  | { state: 'wrong-network'; network?: string };

/** Thrown by unlock() and changeLock() while the PIN attempt limiter makes you wait. */
export class LockedOutError extends WalletError {
  readonly waitMs: number;
  constructor(waitMs: number, message: string) {
    super('LOCKED_OUT', message);
    this.waitMs = waitMs;
  }
}

function readPending(env: string): boolean {
  try {
    return vaultMayHoldPhrase(env);
  } catch {
    return false;
  }
}

function readMethod(env: string): VaultMethod {
  try {
    return envelopeMethod(env);
  } catch {
    return 'passphrase';
  }
}

/** Refuses a new PIN or passphrase that the setup screens would refuse (defence in depth). */
function checkNewSecret(secret: string, method: VaultMethod): void {
  if (method === 'pin') {
    const c = checkPin(secret);
    if (!c.ok) throw new WalletError('BAD_STATE', c.reason);
  } else if (method === 'passphrase') {
    if (typeof secret !== 'string' || secret.length === 0) throw new WalletError('BAD_STATE', t('wallet.chooseAPassword'));
  } else {
    throw new WalletError('BAD_STATE', t('wallet.unknownLockMethod'));
  }
}

/** Turns a refresh failure into a blocking problem, when it is one. */
export function classifyProblem(e: unknown): Problem | undefined {
  if (e instanceof WalletError && e.code === 'WRONG_NETWORK_ENDPOINT') return { kind: 'wrong-network', message: e.message };
  const wrong = findBackendError(e, (b) => b.code === 'WRONG_NETWORK');
  if (wrong) return { kind: 'wrong-network', message: userMessage(wrong) };
  const dis = findBackendError(e, (b) => b.code === 'BAD_RESPONSE' && (b.disagreement !== undefined || /agree/i.test(b.message)));
  if (dis) {
    return {
      kind: 'disagree',
      groups: dis.disagreement ?? [],
      message:
        t('wallet.yourServersGaveDifferent'),
    };
  }
  return undefined;
}

/** 0.17.0: requests each free service received since `before` (the services the pool has, BlockCypher and Blockchair always). */
function requestsSince(pub: PublicServiceBackend, before: ReturnType<PublicServiceBackend['sent']>): NonNullable<Snapshot['serviceRequests']> {
  const now = pub.sent();
  return {
    blockcypher: now.blockcypher - before.blockcypher,
    blockchair: now.blockchair - before.blockchair,
    ...(pub.sochain ? { sochain: now.sochain - before.sochain } : {}),
    ...(pub.dogechain ? { dogechain: now.dogechain - before.dogechain } : {}),
  };
}
