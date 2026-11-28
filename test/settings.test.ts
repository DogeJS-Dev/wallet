import { describe, expect, it } from 'vitest';
import { assessPassphrase } from '../src/lib/passphrase.js';
import {
  MAINNET_CONFIRM_PHRASE,
  checkMainnetPhrase,
  defaultSettings,
  enableMainnet,
  endpointOrigins,
  parseEndpointList,
  useTestnet,
  validateEndpointUrl,
  validateSettings,
  withEndpoints,
} from '../src/lib/settings.js';

describe('settings defaults', () => {
  it('defaults to testnet, mainnet locked, no endpoint, 5 minute auto-lock, lock on hide', () => {
    const s = defaultSettings();
    expect(s.network).toBe('testnet');
    expect(s.mainnetEnabled).toBe(false);
    expect(s.endpoints).toEqual({ testnet: [], mainnet: [] });
    expect(s.autoLockMinutes).toBe(5);
    expect(s.lockOnHide).toBe(true);
    expect(validateSettings(s).ok).toBe(true);
  });
});

describe('mainnet unlock phrase', () => {
  it('requires the exact phrase', () => {
    expect(MAINNET_CONFIRM_PHRASE).toBe('MAINNET');
    expect(checkMainnetPhrase('MAINNET')).toBe(true);
    expect(checkMainnetPhrase('  mainnet ')).toBe(true);
    for (const bad of ['', 'yes', 'MAIN NET', 'MAINNE', 'MAINNETS', 'MAINNET!', 'testnet', 'I understand I can lose my coins']) {
      expect(checkMainnetPhrase(bad)).toBe(false);
    }
  });

  it('enables and switches only with the phrase; testnet switch turns it off again', () => {
    const s = defaultSettings();
    expect(enableMainnet(s, 'ok').ok).toBe(false);
    const r = enableMainnet(s, MAINNET_CONFIRM_PHRASE);
    expect(r.ok && r.settings.network).toBe('mainnet');
    expect(r.ok && r.settings.mainnetEnabled).toBe(true);
    const back = useTestnet(r.ok ? r.settings : s);
    expect(back.network).toBe('testnet');
    expect(back.mainnetEnabled).toBe(false);
  });

  it('refuses stored settings that select mainnet without the unlock', () => {
    const s = { ...defaultSettings(), network: 'mainnet' as const };
    expect(validateSettings(s)).toEqual({ ok: false, reason: 'Mainnet is selected but was never enabled.' });
  });
});

describe('endpoint URL validation', () => {
  it('accepts https anywhere and http only for localhost / 127.0.0.1', () => {
    expect(validateEndpointUrl('https://electrs.example.com/api/')).toEqual({ ok: true, url: 'https://electrs.example.com/api', origin: 'https://electrs.example.com' });
    expect(validateEndpointUrl(' https://x.example ').ok).toBe(true);
    expect(validateEndpointUrl('http://localhost:3002').ok).toBe(true);
    expect(validateEndpointUrl('http://127.0.0.1:3002/api').ok).toBe(true);
    expect(validateEndpointUrl('https://127.0.0.1:3002').ok).toBe(true);
  });

  it('refuses everything else', () => {
    const bad = [
      '',
      'electrs.example.com',
      'http://electrs.example.com',
      'http://192.168.1.10:3002',
      'http://localhost.evil.com',
      'http://127.0.0.2',
      'ftp://x.example',
      'javascript:alert(1)',
      'data:text/plain,hi',
      'https://user:pass@x.example',
      'https://x.example/?a=1',
      'https://x.example/#frag',
      'wss://x.example',
      'https://' + 'a'.repeat(2100) + '.com',
    ];
    for (const b of bad) {
      const r = validateEndpointUrl(b);
      expect(r.ok, b).toBe(false);
    }
    expect((validateEndpointUrl('http://example.com') as { reason: string }).reason).toMatch(/only allowed for localhost/);
  });

  it('parses a list, de-duplicates, bounds its size and points at the bad line', () => {
    expect(parseEndpointList('https://a.example\n\nhttps://a.example/\nhttps://b.example')).toEqual({ ok: true, urls: ['https://a.example', 'https://b.example'] });
    expect(parseEndpointList('')).toMatchObject({ ok: false });
    const r = parseEndpointList('https://a.example\nhttp://b.example');
    expect(r).toMatchObject({ ok: false });
    expect((r as { reason: string }).reason).toMatch(/^Line 2:/);
    expect(parseEndpointList(Array.from({ length: 6 }, (_, i) => `https://e${i}.example`).join('\n'))).toMatchObject({ ok: false });
  });

  it('sets quorum 2 by default for two or more endpoints, and validates it', () => {
    const s = withEndpoints(defaultSettings(), 'testnet', ['https://a.example', 'https://b.example']);
    expect(s.quorum.testnet).toBe(2);
    expect(validateSettings(s).ok).toBe(true);
    expect(endpointOrigins(s)).toEqual(['https://a.example', 'https://b.example']);
    expect(() => withEndpoints(s, 'testnet', ['https://a.example'], 2)).toThrow(RangeError);
    expect(validateSettings({ ...s, quorum: { testnet: 3, mainnet: 1 } }).ok).toBe(false);
    expect(validateSettings({ ...s, endpoints: { testnet: ['http://evil.example'], mainnet: [] } }).ok).toBe(false);
    expect(validateSettings({ ...s, autoLockMinutes: 0 }).ok).toBe(false);
    expect(validateSettings({ ...s, autoLockMinutes: 1440 }).ok).toBe(false);
    expect(validateSettings(null).ok).toBe(false);
  });
});

describe('passphrase guidance', () => {
  it('requires 12+ characters and refuses trivial ones', () => {
    expect(assessPassphrase('short').ok).toBe(false);
    expect(assessPassphrase('short').strength).toBe('too-short');
    expect(assessPassphrase('aaaaaaaaaaaaaaaa').ok).toBe(false);
    expect(assessPassphrase('password123').ok).toBe(false);
    expect(assessPassphrase('PassWord123 ').ok).toBe(false); // 12 characters, but a common word plus digits: rated weak
    expect(assessPassphrase('abcdefghijklmnop').ok).toBe(false); // a run
  });
  it('accepts long random-ish passphrases', () => {
    const a = assessPassphrase('violet tractor puzzle ember lagoon');
    expect(a.ok).toBe(true);
    expect(['fair', 'strong']).toContain(a.strength);
    expect(assessPassphrase('T7#kq9!Lm2@xZ4').strength).toBe('strong');
  });
});
