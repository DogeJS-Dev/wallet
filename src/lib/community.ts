/**
 * The community-server list for a network, validated (0.5.0). The data is in community-servers.ts.
 * Only https URLs that pass the normal endpoint rules are offered. A TEST build (build.mjs
 * --test-rules ... --test-community FILE, never written into the site) may replace the list so the
 * end-to-end test can point it at local fake servers.
 */
import { COMMUNITY_SERVERS, type CommunityServer } from './community-servers.js';
import { validateEndpointUrl, type WalletNetwork } from './settings.js';

export type { CommunityServer } from './community-servers.js';

declare const __DOGEJS_TEST_COMMUNITY__: string | undefined;
const TEST_LIST: string = typeof __DOGEJS_TEST_COMMUNITY__ === 'string' ? __DOGEJS_TEST_COMMUNITY__ : '';

/** Validated list. `source` defaults to the built-in data (or the test build's replacement). */
export function communityServers(network: WalletNetwork, source?: { testnet: CommunityServer[]; mainnet: CommunityServer[] }): CommunityServer[] {
  const data = source ?? (TEST_LIST ? (JSON.parse(TEST_LIST) as typeof COMMUNITY_SERVERS) : COMMUNITY_SERVERS);
  const out: CommunityServer[] = [];
  for (const s of data[network] ?? []) {
    if (!s || typeof s.url !== 'string' || typeof s.operator !== 'string') continue;
    const c = validateEndpointUrl(s.url);
    if (!c.ok) continue;
    // Built-in entries must be https. Only the test build's replacement list may use local http.
    if (!c.url.startsWith('https://') && !(TEST_LIST && source === undefined)) continue;
    if (!out.some((o) => o.url === c.url)) out.push({ url: c.url, operator: s.operator.slice(0, 40) });
  }
  return out;
}

/** Origins of the community servers for a network (the runtime connect-src includes them). */
export function communityOrigins(network: WalletNetwork, source?: { testnet: CommunityServer[]; mainnet: CommunityServer[] }): string[] {
  const out: string[] = [];
  for (const s of communityServers(network, source)) {
    const o = new URL(s.url).origin;
    if (!out.includes(o)) out.push(o);
  }
  return out;
}
