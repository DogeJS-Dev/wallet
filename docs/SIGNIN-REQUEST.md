# Sign-in request (DogeJS Wallet 0.6.0)

How a website asks the DogeJS Wallet to sign the visitor in, and why each rule exists. The site
side is `@dogejs/signin` 0.6.0 (`src/popup.ts`, used by `<doge-signin>`); the wallet side is
`src/lib/signin-request.ts` (the rules), `src/ui/signin-bridge.ts` (the messages) and
`src/ui/views/signin.ts` (the screen).

## What the wallet will do, and nothing else

The wallet accepts exactly **one** kind of sign-in request from another site: sign a DogeJS sign-in
challenge (the challenge format of `@dogejs/signin`, version 1) with one of its receive
addresses. (0.7.0 adds a second, separate request type, the payment request:
[PAY-REQUEST.md](PAY-REQUEST.md). One request per window, of either type.) It never signs any other text for a site, never signs transactions for a site, and
tells the site nothing before the person approves, apart from the fact that the wallet page loaded.

## Flow

```
site (opener)                                      wallet (popup)
-------------                                      --------------
window.open(walletUrl)  ---- nothing in the URL ---->  loads, starts locked
                        <--- { type: "dogejs-wallet:ready", v: 1 }   (to "*")
checks event.source === popup
       event.origin === origin of walletUrl
postMessage(request, walletOrigin) ---------------->  checks event.source === window.opener
                                                      origin := event.origin (from the browser)
                                                      validates (below); refused -> says why
                                                      unlock (PIN or password), or create a wallet
                                                      approval sheet: Sign in / Cancel
                        <--- result, posted to event.source with targetOrigin = event.origin
rebuilds the text itself, verifySignIn(...)           green check, closes itself
```

### Messages

All messages are plain objects sent with `postMessage` (structured clone). Version `v` is 1.

| Message | Direction | Content |
| --- | --- | --- |
| `dogejs-wallet:ready` | wallet -> opener, target `*` | `{ type, v }`. Nothing else. |
| `dogejs-signin:request` | site -> wallet, target = wallet origin | `{ type, v, id, challenge }`. `id`: 1 to 64 of `A-Z a-z 0-9 - _`. `challenge`: `{ domain, uri, statement?, network, nonce, issuedAt, expirationTime, notBefore?, requestId?, resources? }`, the fields of a sign-in message **without the address**. No other keys are allowed at either level. |
| `dogejs-signin:result` (signed) | wallet -> site, target = request origin | `{ type, v, id, ok: true, address, signature }` |
| `dogejs-signin:result` (not signed) | wallet -> site, target = request origin | `{ type, v, id, ok: false, error: "rejected" \| "refused" \| "busy", reason? }` |

The site sends fields, not text, because the wallet chooses the address: the challenge text has the
address on its second line. The wallet writes the standard text with that address
(`challengeText`), parses it back strictly (`parseChallengeText`: it must rebuild to exactly the
same text), shows it, and signs exactly that text. Tests check that the text is byte-identical to
`createSignInMessage` of `@dogejs/signin` and that `verifySignIn` accepts the signature.

The site trusts nothing in the answer: `<doge-signin>` rebuilds the text from its own fields and the
returned address and runs `verifySignIn` with its own domain, nonce, network and URI.

## Rules the wallet enforces (all must hold)

| Rule | Refusal code | Told to the site? |
| --- | --- | --- |
| The message comes from `window.opener` (any other window is ignored silently). | none | no |
| It is a plain object of exactly the shape above; strings where strings belong; the challenge fields pass the format's own checks (lowercase host, absolute printable-ASCII URI, statement without line breaks, bidi or zero-width characters, nonce 16 to 128 letters or digits, strict UTC timestamps, expiry after issue). Anything else, including text to sign or a transaction, is refused. | `malformed` | yes |
| The requesting origin (from `MessageEvent.origin`, never from the message) is `https:`, or `http:` on `localhost` / `127.0.0.1` / `[::1]`. Opaque (`null`) origins are refused. | `insecure_origin` | yes |
| **Anti-phishing:** `domain` equals the requesting origin's host (with port), exactly. | `domain_mismatch` | yes |
| `uri` is on the requesting origin. | `uri_mismatch` | yes |
| `network` equals the wallet's current network. | `wrong_network` | **no**: answered as `rejected` when the person closes it, so the site does not learn the wallet's network |
| An expiry is present; now is before it; issue time and not-before are at most 5 minutes in the future; the expiry is at most 24 hours away. Checked again when "Sign in" is pressed. | `no_expiry`, `expired`, `not_yet_valid`, `expiry_too_far` | yes |
| Length limits: whole request 4,096 characters as JSON; statement 512; URI 512; at most 8 resources; request ID 128; the signed text (with the longest address) 2,048. | `too_large` | yes |
| One request per wallet window. A second, different request gets `busy`; a repeat of the same `id` is ignored. | none | `busy` |

Refusal codes that are sent describe only the request itself, which the site can work out on its
own, so they reveal nothing about the wallet.

## The screen

- Before anything is shown, the request is validated. A refusal shows the requesting site, the
  reason in plain words and "Nothing was signed and nothing was shared." It needs no unlock.
- No wallet yet: "You need a DogeJS Wallet on this device first", with **Create a wallet** (the
  normal create or restore flow, with a banner naming the site) and **Cancel**. When the new wallet
  opens, the request comes back; the server step is skipped (no server is needed to sign).
- Locked: the normal PIN or password unlock, with a banner "<site> wants you to sign in. Unlock to
  continue." The attempt limiter and auto-lock are unchanged.
- Watch-only: it cannot sign; **Close** answers `rejected`.
- 0.7.0: on mainnet, a wallet whose recovery phrase is not backed up yet shares no address: "Back up
  your wallet first", **Close** answers `rejected`.
- Approval sheet: "Sign-in request", the site's host large, "wants you to sign in", its full origin,
  the address that will be shared (receive address #0, or a chooser of the receive addresses when
  there are several), the network, the statement, "Show the full message" (the exact text), and
  **Sign in** / **Cancel**. Both buttons are armed only 0.7 s after the sheet appears, so a click
  meant for the site cannot land on them.
- Sign in: signs with that address's key (`Wallet.signMessage`, which self-checks the signature),
  posts `{ address, signature }`, shows a green check and closes the window 1.4 s later.
- Cancel, or closing the window (`pagehide`): posts `rejected`.

## Security notes

- **CSP is unchanged.** `postMessage` and `window.opener` are not governed by Content Security
  Policy; the build-time policy and the runtime `connect-src` narrowing are byte-for-byte the same
  as 0.5.0. The app still refuses to run inside a frame.
- The site opens the popup without `noopener` (the wallet needs `window.opener` to answer). The
  wallet only ever posts to the opener; it never reads or navigates it.
- Hosting: when the wallet is served from the same origin as the site (as on dogejs.com), that site
  already shares the wallet's origin and storage; the request rules still apply, but the protection
  between the two is the same-origin policy, not this protocol. Third-party sites are on other
  origins and can only exchange the messages above.
- A COOP header (`Cross-Origin-Opener-Policy: same-origin`) on either side would cut `window.opener`
  and stop the protocol; the site then sees "The wallet did not answer". The site files set no such
  header (they are static files; the live host's own headers were not checked).
- Not covered: a malicious extension or a compromised wallet host can do anything the page can.
