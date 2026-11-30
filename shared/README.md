# shared (vendored copy)

This folder holds a **vendored copy of rate.ts** from the source that Shop mode, Payment Links and Watch build from.
Doge on X uses the exchange-rate code (CoinGecko, keyless) and the DOM helpers, and is bundled into this repository's build. The
other files of that source (storage, servers, the free public service, the QR code) are not needed here and are not copied.

- The canonical copy is in the **payment-links** repository: https://github.com/DogeJS-Dev/payment-links/tree/main/shared
- Do not edit these files here. Change the canonical copy in **payment-links**, then copy the same files here:

```sh
# from a folder that holds checkouts of both repositories next to each other
for f in rate.ts; do cp payment-links/shared/$f wallet/shared/$f; done
```

Then build and test this repository, and tag a new version.
