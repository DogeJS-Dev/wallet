/**
 * 0.12.0: the timeline of a sent payment (signed, accepted, in a block, settled) and a plain-text receipt
 * of one transaction. A receipt holds only what is public on the blockchain (amount, fee, recipient
 * address, transaction id, time, confirmations): no recovery words, keys, PIN, xpub, balance or other
 * addresses of the wallet.
 */

import { formatDoge } from '@dogejs/core';
import type { HistoryEntry } from './history.js';
import { t } from './i18n.js';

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
    { id: 'signed', label: t('receipt.signedOnThisDevice'), state: 'done' },
    {
      id: 'accepted',
      label: rejected ? t('receipt.refusedByTheNetwork') : notSent ? (i.outbox === 'unknown' ? t('receipt.notSureItReached') : t('receipt.notSentYet')) : t('receipt.acceptedByTheNetwork'),
      state: rejected ? 'bad' : accepted ? 'done' : 'now',
    },
    {
      id: 'block',
      label: i.trouble === 'reorged' ? t('receipt.reorganizedItLeftIts') : i.trouble === 'dropped' ? t('receipt.noLongerListedBy') : conf > 0 ? t('receipt.inABlock') : t('receipt.waitingForABlock'),
      ...(conf > 0 && !i.trouble ? { detail: t('receipt.confirmations', { n: conf }) } : {}),
      state: i.trouble ? 'bad' : !accepted ? 'next' : conf > 0 ? 'done' : 'now',
    },
    {
      id: 'settled',
      label: settled ? t('receipt.settled') : t('receipt.settledAtConfirmations', { settleAt: i.settleAt }),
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
  const title = e.kind === 'receive' ? t('receipt.dogecoinPaymentReceived') : e.kind === 'send' ? t('receipt.dogecoinPaymentSent') : t('receipt.dogecoinTransferBetweenOwn');
  lines.push(title + (network === 'testnet' ? t('receipt.testNetwork') : ''));
  lines.push('');
  if (e.kind === 'send') {
    if (e.paid && e.paid.length > 1) {
      lines.push(t('receipt.paidRecipientsTotal', { count: e.paid.length, amt: amt(e.toOthers) }));
      e.paid.forEach((p, n) => lines.push(t('receipt.to2', { v: n + 1, amt: amt(p.value), address: p.address })));
    } else {
      lines.push(t('receipt.amount', { amt: amt(e.toOthers) }));
      if (e.counterparties.length) lines.push(t('receipt.to', { v: e.counterparties.join(', ') }));
    }
    if (e.fee !== undefined) lines.push(t('receipt.networkFee', { amt: amt(e.fee) }));
  } else if (e.kind === 'receive') {
    lines.push(t('receipt.amount', { amt: amt(e.received) }));
  } else if (e.fee !== undefined) {
    lines.push(t('receipt.networkFee', { amt: amt(e.fee) }));
  }
  if (opts.extra) lines.push(opts.extra);
  lines.push(t('receipt.date', { v: e.time ? receiptTime(e.time * 1000) : t('receipt.notInABlock', { receiptTime: receiptTime(opts.now ?? Date.now()) }) }));
  lines.push(t('receipt.status', { v: e.confirmed ? t('receipt.confirmations', { n: e.confirmations }) : t('receipt.pending') }));
  lines.push(t('receipt.transactionId', { txid: e.txid }));
  lines.push('');
  lines.push(t('receipt.anyoneCanLookUp'));
  return lines.join('\n');
}
