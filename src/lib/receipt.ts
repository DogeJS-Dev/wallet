/**
 * 0.12.0: the timeline of a sent payment (signed, accepted, in a block, settled) and a plain-text receipt
 * of one transaction. A receipt holds only what is public on the blockchain (amount, fee, recipient
 * address, transaction id, time, confirmations): no recovery words, keys, PIN, xpub, balance or other
 * addresses of the wallet.
 */

import { formatDoge } from '@dogejs/core';
import type { HistoryEntry } from './history.js';

export type StepState = 'done' | 'now' | 'next' | 'bad';
export interface TimelineStep {
  id: 'signed' | 'accepted' | 'block' | 'settled';
  label: string;
  detail?: string;
  state: StepState;
}

export interface TimelineInput {
  /** The server listed the transaction (outbox "sent", or it is in the history). */
  accepted: boolean;
  /** Confirmations seen (0 = not in a block). */
  confirmations: number;
  /** Confirmations at which the wallet stops following it. */
  settleAt: number;
  /** Left its block (reorganization) or dropped. */
  trouble?: 'reorged' | 'dropped';
  /** The outbox says it may not have reached the network, or was refused. */
  outbox?: 'signed' | 'unknown' | 'rejected';
}

/** Four plain steps for a payment this wallet sent. Exactly one step is "now" unless all are done. */
export function paymentTimeline(i: TimelineInput): TimelineStep[] {
  const conf = Math.max(0, i.confirmations);
  const settled = conf >= i.settleAt;
  const rejected = i.outbox === 'rejected';
  const notSent = i.outbox === 'signed' || i.outbox === 'unknown';
  const accepted = i.accepted && !rejected && !notSent;
  const steps: TimelineStep[] = [
    { id: 'signed', label: 'Signed on this device', state: 'done' },
    {
      id: 'accepted',
      label: rejected ? 'Refused by the network' : notSent ? (i.outbox === 'unknown' ? 'Not sure it reached the network' : 'Not sent yet') : 'Accepted by the network',
      state: rejected ? 'bad' : accepted ? 'done' : 'now',
    },
    {
      id: 'block',
      label: i.trouble === 'reorged' ? 'Reorganized: it left its block, waiting for a new one' : i.trouble === 'dropped' ? 'No longer listed by your server' : conf > 0 ? 'In a block' : 'Waiting for a block (about a minute)',
      ...(conf > 0 && !i.trouble ? { detail: `${conf} confirmation${conf === 1 ? '' : 's'}` } : {}),
      state: i.trouble ? 'bad' : !accepted ? 'next' : conf > 0 ? 'done' : 'now',
    },
    {
      id: 'settled',
      label: settled ? 'Settled' : `Settled at ${i.settleAt} confirmations`,
      state: settled && !i.trouble ? 'done' : accepted && conf > 0 && !i.trouble ? 'now' : 'next',
    },
  ];
  return steps;
}

const pad = (n: number): string => String(n).padStart(2, '0');
/** "2026-11-30 14:05" in local time. */
export function receiptTime(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * The receipt text. `extra` may add one line such as the value in a currency. Only public chain data.
 */
export function receiptText(e: HistoryEntry, network: 'mainnet' | 'testnet', opts: { extra?: string; now?: number } = {}): string {
  const lines: string[] = [];
  const amt = (k: bigint): string => `${formatDoge(k, { minDecimals: 2 })} DOGE`;
  const title = e.kind === 'receive' ? 'Dogecoin payment received' : e.kind === 'send' ? 'Dogecoin payment sent' : 'Dogecoin transfer between own addresses';
  lines.push(title + (network === 'testnet' ? ' (test network)' : ''));
  lines.push('');
  if (e.kind === 'send') {
    if (e.paid && e.paid.length > 1) {
      lines.push(`Paid ${e.paid.length} recipients, total ${amt(e.toOthers)}`);
      e.paid.forEach((p, n) => lines.push(`  ${n + 1}. ${amt(p.value)} to ${p.address}`));
    } else {
      lines.push(`Amount: ${amt(e.toOthers)}`);
      if (e.counterparties.length) lines.push(`To: ${e.counterparties.join(', ')}`);
    }
    if (e.fee !== undefined) lines.push(`Network fee: ${amt(e.fee)}`);
  } else if (e.kind === 'receive') {
    lines.push(`Amount: ${amt(e.received)}`);
  } else if (e.fee !== undefined) {
    lines.push(`Network fee: ${amt(e.fee)}`);
  }
  if (opts.extra) lines.push(opts.extra);
  lines.push(`Date: ${e.time ? receiptTime(e.time * 1000) : `not in a block yet (${receiptTime(opts.now ?? Date.now())})`}`);
  lines.push(`Status: ${e.confirmed ? `${e.confirmations} confirmation${e.confirmations === 1 ? '' : 's'}` : 'pending'}`);
  lines.push(`Transaction id: ${e.txid}`);
  lines.push('');
  lines.push('Anyone can look up this transaction id on a Dogecoin block explorer.');
  return lines.join('\n');
}
