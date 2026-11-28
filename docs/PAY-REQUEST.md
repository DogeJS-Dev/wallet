# Payment request (DogeJS Wallet 0.7.0)

How a website asks the DogeJS Wallet to pay, and why each rule exists. It mirrors the sign-in
request ([SIGNIN-REQUEST.md](SIGNIN-REQUEST.md)): same pop-up, same `ready` handshake, same origin
rules. The site side is `@dogejs/pay` 0.7.0 (`src/wallet-popup.ts`, used by `<doge-pay>`'s "Pay with
DogeJS Wallet"); the wallet side is `src/lib/pay-request.ts` (the rules), `src/ui/signin-bridge.ts`
(the messages, shared with sign-in) and `src/ui/views/payreq.ts` (the screen).

## What the wallet will do, and nothing else

The wallet accepts exactly **two** kinds of request from another site: the sign-in request, and
this one: "pay this amount, in koinu, to this address, on this network". It shows its own approval
sheet, and only the person's **Pay** sends anything. The payment is built, checked, signed and
broadcast by the same send flow as a payment typed into the wallet, with every guard. It never
pays automatically, never remembers a site, handles one request per pop-up, and tells the site
nothing before the person decides, apart from the fact that the wallet page loaded.

## Flow

```
site (opener)                                      wallet (pop-up)
-------------                                      ---------------
window.open(walletUrl)  ---- nothing in the URL ---->  loads, starts locked
                        <--- { type: "dogejs-wallet:ready", v: 1 }   (to "*")
checks event.source === popup
       event.origin === origin of walletUrl
postMessage(request, walletOrigin) ---------------->  checks event.source === window.opener
                                                      origin := event.origin (from the browser)
                                                      validates (below); refused -> says why
                                                      takes the cross-window lock (else "busy")
                                                      unlock (PIN or password)
                                                      refresh, build the payment (send flow)
                                                      approval sheet: Pay / Cancel
                                                      mainnet: PIN or password again
                                                      sign, verify, outbox, broadcast once
                        <--- result, posted to event.source with targetOrigin = event.origin
"Payment sent", keeps watching the address            green check, closes itself
its own detection -> green check
```

### Messages

All messages are plain objects sent with `postMessage` (structured clone). Version `v` is 1.

| Message | Direction | Content |
| --- | --- | --- |
| `dogejs-wallet:ready` | wallet -> opener, target `*` | `{ type, v }`. Nothing else. Sent again if the wallet page reloads; the site then sends the same request (same `id`) again. |
| `dogejs-pay:request` | site -> wallet, target = wallet origin | `{ type, v, id, payment: { address, amount, network, label? } }`. `id`: 1 to 64 of `A-Z a-z 0-9 - _`. `amount`: koinu (1 DOGE = 100,000,000 koinu) as a decimal **string**. `network`: `"mainnet"` or `"testnet"`. No other keys at either level. |
| `dogejs-pay:result` (paid) | wallet -> site, target = request origin | `{ type, v, id, ok: true, txid }` (64 lowercase hex) |
| `dogejs-pay:result` (not paid) | wallet -> site, target = request origin | `{ type, v, id, ok: false, error, reason? }`, `error` one of `rejected` (cancelled, closed, or a refusal that is not told), `refused` (with `reason`), `busy`, `failed` (the network refused the transaction; nothing moved), `unclear` (the broadcast may or may not have gone out) |

The site does not trust the answer either: `<doge-pay>` shows "Payment sent" but reaches its green
check only when its own detection (`api`) sees the payment on the address.

## Rules the wallet enforces (all must hold)

| Rule | Refusal code | Told to the site? |
| --- | --- | --- |
| The message comes from `window.opener` (any other window is ignored silently). Messages of any other `type` are ignored. | none | no |
| A plain object of exactly the shape above, `v` 1, a valid `id`. Fees, change, raw transactions or text to sign are not accepted (unknown keys are refused). | `malformed` | yes |
| The requesting origin (from `MessageEvent.origin`, never from the message) is `https:`, or `http:` on `localhost` / `127.0.0.1` / `[::1]`. Opaque (`null`) origins are refused. | `insecure_origin` | yes |
| `address` is a valid Dogecoin address (Base58Check, version byte) **of the network the request names**, letters and digits only, at most 40 characters. | `bad_address` (`too_large` when longer) | yes |
| `amount` is a string of 1 to 19 digits, no sign, no leading zero, no decimal point (a JSON number is refused: it could have been rounded), at least 1,000,000 koinu (0.01 DOGE, the wallet's own minimum) and at most `MAX_MONEY` (10,000,000,000 DOGE). | `bad_amount` | yes |
| `label`, if present: a string of at most 100 characters without control, line-break, bidi or zero-width characters. Shown as plain text. | `malformed` / `too_large` | yes |
| The whole request is at most 1,024 characters as JSON. | `too_large` | yes |
| `network` equals the wallet's current network. | `wrong_network` | **no**: answered as `rejected` when the person closes it, so the site does not learn the wallet's network |
| One request per wallet window (sign-in or payment). A second, different request gets `busy`; a repeat of the same `id` is ignored. | none | `busy` |
| No other wallet window in this browser has a payment request open (Web Locks, `navigator.locks`, lock `dogejs-wallet-pay-request`, held until the request is answered). | none | `busy` |

Refusal codes that are sent describe only the request itself, which the site can work out on its
own. Insufficient funds, a missing server, servers that disagree or a watch-only wallet are told to
the site only as `rejected` when the person closes the window: they would reveal something about
the wallet.

## The screen

- Refused: the requesting site, "Refused." and the reason in plain words, "Nothing was paid and
  nothing was shared." No unlock needed. **Close**.
- No wallet on this device: says so, with **Create a wallet** and **Cancel**. Watch-only: cannot pay.
- Locked: the normal PIN or password unlock with a banner "<site> requests a payment. Unlock to
  continue." The attempt limiter and auto-lock are unchanged.
- No server connected: "No server is connected. The wallet needs a server to check your coins and
  send the payment." **Connect a server** (back to the request afterwards) / **Cancel**.
- The wallet refreshes (the send flow needs a fresh, agreed view of your coins), then builds the
  payment with `SendFlow.prepare({ recipient, amount, sweep: false, subtractFee: false })`:
  - not enough spendable coins: "Not enough DOGE. This payment needs X plus the network fee. You
    can spend Y." **Close**;
  - servers that disagree, a server on the wrong network: the same block as for any payment,
    **Check again** / **Cancel**;
  - the built payment must be exactly the request (recipient, amount, standard mode), or it is not
    offered.
- The approval sheet: "Payment request", the site's host large, "requests a payment", its full
  origin, the amount large (tabular digits), the label, the full address in groups of four, the
  network fee, the total, the balance afterwards, the network, the result of the independent fee
  check, then **Pay** / **Cancel**, armed only 0.7 s after the sheet appears (a click meant for the
  site cannot land on them).
- **Pay** on mainnet asks for the PIN (keypad) or password again on the sheet
  (`Wallet.verifyLock`, through the attempt limiter) before signing. On testnet it signs at once.
- Then `SendFlow.confirm()`: the fee check again, sign, `verifyTransaction`, outputs compared with
  the review, written to the outbox, broadcast once. "Sent" -> `{ txid }` to the site, a green
  check "Payment sent", and the window closes 1.6 s later. "Refused by the network" -> `failed`.
  "Not sure it was sent" -> **Try again (same transaction)**, or **Close** -> `unclear`. The payment
  stays in the wallet's outbox and activity like any other.
- **Cancel**, or closing the window (`pagehide`): `rejected`.

## Security notes

- **CSP is unchanged.** `postMessage`, `window.opener` and Web Locks are not governed by Content
  Security Policy. The payment's network traffic is the wallet's own, to its own servers, under
  the same runtime `connect-src` narrowing.
- Every guard of a normal payment applies because it is a normal payment: `requirePrevTx`, core's
  fee guards (absolute and relative) and the second fee check, signature verification after
  signing, the outbox (one broadcast, retry with the same bytes), the servers-disagree block, the
  wrong-network refusal of servers and addresses, insufficient funds, verified-confirmation holds.
- Changes to the security model, plainly: a site can now **ask** the wallet to pay. The wallet
  shows the requesting origin as the browser reports it, but it cannot know what the payment is
  for: a malicious site can ask for any amount to any address, and the person's approval is the
  only defence (hence the large site name, the full address, the arming delay and, on mainnet, the
  PIN or password again). A site learns a txid only after the person paid.
- The site opens the pop-up without `noopener` (the wallet needs `window.opener` to answer). The
  wallet only ever posts to the opener; it never reads or navigates it.
- Hosting: when the wallet is served from the same origin as the site (as on dogejs.com), that site
  already shares the wallet's origin and storage; the rules still apply, but the protection between
  the two is the same-origin policy, not this protocol. Third-party sites are on other origins and
  can only exchange the messages above.
- A COOP header (`Cross-Origin-Opener-Policy: same-origin`) on either side cuts `window.opener` and
  stops the protocol; the site then says "The wallet did not answer".
- Not covered: a malicious extension or a compromised wallet host can do anything the page can.
