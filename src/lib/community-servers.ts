/**
 * Built-in community servers (0.5.0). Data only: add a server by adding an entry.
 *
 * Each entry must be a free, keyless, CORS-enabled Esplora-style Dogecoin indexer that a static
 * page can call directly. None is ever selected for you: the app only offers them on "Connect
 * your server", checks each one there (reachable, answers in time, right network), and uses one
 * only after you tap "Use this server". They promise no uptime.
 *
 * Checked 2026-11-27: both QED instances timed out from two networks (testnet: no answer within
 * 20 s; mainnet: HTTP 522 from the CDN in front of it). Other free options need an API key, which a
 * static app cannot keep secret, or refuse browser requests.
 */
export interface CommunityServer {
  /** Base URL (https). */
  url: string;
  /** Who runs it, as shown on screen. */
  operator: string;
}

export const COMMUNITY_SERVERS: { testnet: CommunityServer[]; mainnet: CommunityServer[] } = {
  testnet: [{ url: 'https://doge-electrs-testnet-demo.qed.me', operator: 'QED' }],
  mainnet: [{ url: 'https://doge-electrs-demo.qed.me', operator: 'QED' }],
};
