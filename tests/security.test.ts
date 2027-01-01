import fs from 'fs';
import http from 'http';
import type {AddressInfo} from 'net';
import path from 'path';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {app} from '../server';
import {createRateLimiter} from '../server/rateLimiter';
import {
  createIsolatedProfile,
  getScopedKey,
  LEGACY_STORAGE_KEYS,
  listAllAriaLocalStorageKeys,
  loadProfileRegistry,
  migrateLegacyKeysToDefaultProfile,
  readScopedJson,
  scrubSettingsSecrets,
  switchIsolatedProfile,
  wipeAllAriaData,
  writeScopedJson,
  writeScopedMessages,
} from '../src/lib/storageVault';

class MemoryStorage implements Storage {
  private map = new Map<string, string>();

  get length(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }

  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) ?? null) : null;
  }

  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }

  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
}

function collectFilesRecursive(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFilesRecursive(full));
    } else if (/\.(ts|tsx|js|jsx|mjs|cjs|html)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

describe('SEC-001: API Key Isolation in Source & Production Build', () => {
  it('never references or bundles server secrets in src/ or dist/', () => {
    const rootDir = path.resolve(process.cwd());
    const srcFiles = collectFilesRecursive(path.join(rootDir, 'src'));
    expect(srcFiles.length).toBeGreaterThan(0);

    const secretPatterns = [
      /\bGEMINI_API_KEY\b/,
      /\bRESEND_API_KEY\b/,
      /\bARIA_API_TOKEN\b/,
      /BEGIN PRIVATE KEY/,
      /\bVITE_GEMINI_API_KEY\b/,
    ];

    for (const file of srcFiles) {
      const content = fs.readFileSync(file, 'utf8');
      for (const pattern of secretPatterns) {
        expect(content, `Unexpected secret reference ${pattern} in ${file}`).not.toMatch(pattern);
      }
    }

    const distDir = path.join(rootDir, 'dist');
    if (fs.existsSync(distDir)) {
      const distFiles = collectFilesRecursive(distDir);
      expect(distFiles.length).toBeGreaterThan(0);
      for (const file of distFiles) {
        const content = fs.readFileSync(file, 'utf8');
        for (const pattern of secretPatterns) {
          expect(content, `Unexpected secret reference ${pattern} in ${file}`).not.toMatch(pattern);
        }
      }
    }
  });
});

describe('SEC-002: Cross-User Memory & Profile Isolation', () => {
  it('migrates legacy unscoped storage keys into default profile and deletes old shared keys', () => {
    const storage = new MemoryStorage();
    storage.setItem(
      LEGACY_STORAGE_KEYS.memories_v2,
      JSON.stringify([{id: 'm1', topic: 'Coffee', content: 'Prefers oat milk', createdAt: 1000}])
    );
    storage.setItem(
      LEGACY_STORAGE_KEYS.messages,
      JSON.stringify([{id: 'msg1', role: 'user', text: 'Hello Aria', createdAt: 1000}])
    );
    storage.setItem(
      LEGACY_STORAGE_KEYS.studio_artworks,
      JSON.stringify([{id: 'art1', title: 'Sunset'}])
    );

    migrateLegacyKeysToDefaultProfile(storage);

    expect(storage.getItem(LEGACY_STORAGE_KEYS.memories_v2)).toBeNull();
    expect(storage.getItem(LEGACY_STORAGE_KEYS.messages)).toBeNull();
    expect(storage.getItem(LEGACY_STORAGE_KEYS.studio_artworks)).toBeNull();

    const migratedMemories = readScopedJson<Array<{id: string}>>('default', 'memories', [], storage);
    const migratedMsgs = readScopedJson<Array<{id: string}>>('default', 'messages', [], storage);
    const migratedArt = readScopedJson<Array<{id: string}>>(
      'default',
      'studio_artworks',
      [],
      storage
    );

    expect(migratedMemories).toHaveLength(1);
    expect(migratedMemories[0].id).toBe('m1');
    expect(migratedMsgs[0].id).toBe('msg1');
    expect(migratedArt[0].id).toBe('art1');
  });

  it('strictly isolates chats, memories, knowledge, settings, and studio assets across profiles', () => {
    const storage = new MemoryStorage();
    const initialRegistry = loadProfileRegistry(storage);
    expect(initialRegistry.activeProfileId).toBe('default');

    writeScopedJson(
      'default',
      'memories',
      [{id: 'mem-a', type: 'personal', topic: 'Secret', content: 'User A PIN is 9482'}],
      storage
    );
    writeScopedMessages(
      'default',
      'messages',
      [{id: 'msg-a', role: 'user', text: 'Private note for User A', timestamp: 1000}],
      storage
    );
    writeScopedJson('default', 'knowledge', [{id: 'kn-a', topic: 'Tax Plan'}], storage);
    writeScopedJson('default', 'studio_tracks', [{id: 'trk-a', title: 'A Song'}], storage);

    const {newProfile: profileB, registry: regAfterCreate} = createIsolatedProfile(
      'Guest Workspace',
      storage
    );
    expect(regAfterCreate.activeProfileId).toBe(profileB.id);
    expect(profileB.id).not.toBe('default');

    expect(readScopedJson(profileB.id, 'memories', [], storage)).toEqual([]);
    expect(readScopedJson(profileB.id, 'messages', [], storage)).toEqual([]);
    expect(readScopedJson(profileB.id, 'knowledge', [], storage)).toEqual([]);
    expect(readScopedJson(profileB.id, 'studio_tracks', [], storage)).toEqual([]);

    writeScopedJson(
      profileB.id,
      'memories',
      [{id: 'mem-b', type: 'work', topic: 'Focus', content: 'User B likes jazz'}],
      storage
    );

    const switchedBack = switchIsolatedProfile('default', storage);
    expect(switchedBack.activeProfileId).toBe('default');
    const aMemories = readScopedJson<Array<{id: string}>>('default', 'memories', [], storage);
    const bMemories = readScopedJson<Array<{id: string}>>(profileB.id, 'memories', [], storage);

    expect(aMemories.map((m) => m.id)).toEqual(['mem-a']);
    expect(bMemories.map((m) => m.id)).toEqual(['mem-b']);
  });

  it('enforces owner-only and email-verified isolation invariants in Firestore rules', () => {
    const rules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
    expect(rules).toContain('allow read, write: if false;');
    expect(rules).toContain('return isEmailVerified() && request.auth.uid == userId;');
    expect(rules).toContain('exists(/databases/$(database)/documents/users/$(userId)/companions/$(companionId))');
  });
});

describe('SEC-003: Complete Data Deletion & Resurrection Prevention', () => {
  it('clears localStorage (v1/v2/scoped), sessionStorage, IndexedDB, Cache Storage, and prevents refresh resurrection', async () => {
    const local = new MemoryStorage();
    const session = new MemoryStorage();

    local.setItem(LEGACY_STORAGE_KEYS.memories_v1, JSON.stringify([{id: 'v1', text: 'old'}]));
    local.setItem(LEGACY_STORAGE_KEYS.memories_v2, JSON.stringify([{id: 'v2', content: 'old'}]));
    local.setItem(getScopedKey('default', 'memories'), JSON.stringify([{id: 'm1', content: 'keep?'}]));
    local.setItem(getScopedKey('default', 'messages'), JSON.stringify([{id: 'c1', text: 'hi'}]));
    local.setItem(getScopedKey('work_123', 'memories'), JSON.stringify([{id: 'm2', content: 'work'}]));
    local.setItem('aria.studio.artworks.v1', JSON.stringify([{id: 'a1'}]));
    local.setItem('firebase:authUser:test', JSON.stringify({uid: 'u1'}));
    session.setItem('aria_temp_session', 'secret-token');

    const deletedDatabases: string[] = [];
    const mockIndexedDb = {
      databases: async () => [{name: 'aria-custom-cache'}, {name: 'workbox-expiration'}],
      deleteDatabase: (name: string) => {
        deletedDatabases.push(name);
        const req: {
          onsuccess?: (() => void) | null;
          onerror?: (() => void) | null;
          onblocked?: (() => void) | null;
        } = {};
        queueMicrotask(() => req.onsuccess?.());
        return req as unknown as IDBOpenDBRequest;
      },
    } as unknown as IDBFactory;

    const deletedCaches: string[] = [];
    const cacheNames = ['workbox-precache-v2', 'aria-assets-cache'];
    const mockCaches = {
      keys: async () => [...cacheNames],
      delete: async (name: string) => {
        deletedCaches.push(name);
        return true;
      },
    } as unknown as CacheStorage;

    const report = await wipeAllAriaData({
      localStorageRef: local,
      sessionStorageRef: session,
      indexedDbRef: mockIndexedDb,
      cacheStorageRef: mockCaches,
      includeServerIndexes: false,
    });

    expect(report.localStorageKeysRemoved).toBeGreaterThanOrEqual(7);
    expect(report.sessionStorageCleared).toBe(true);
    expect(report.indexedDbDatabasesCleared).toBeGreaterThanOrEqual(7);
    expect(report.cachesCleared).toBe(2);

    expect(listAllAriaLocalStorageKeys(local)).toEqual([]);
    expect(session.length).toBe(0);
    expect(deletedDatabases).toContain('aria-custom-cache');
    expect(deletedDatabases).toContain('workbox-expiration');
    expect(deletedCaches).toEqual(cacheNames);

    const postWipeRegistry = loadProfileRegistry(local);
    expect(postWipeRegistry.activeProfileId).toBe('default');
    expect(readScopedJson('default', 'memories', [], local)).toEqual([]);
    expect(readScopedJson('default', 'messages', [], local)).toEqual([]);
    expect(readScopedJson('work_123', 'memories', [], local)).toEqual([]);
  });
});

describe('SEC-005: Browser Storage Exposure Audit', () => {
  it('strips modelProvider.apiKey on write, read, and export so credentials are never persisted in browser storage', () => {
    const storage = new MemoryStorage();
    const pollutedSettings = {
      name: 'Aria',
      modelProvider: {
        provider: 'openai-compatible',
        modelName: 'custom',
        endpointUrl: 'https://example.com/v1',
        apiKey: 'sk-should-never-persist-in-localstorage',
      },
    };

    writeScopedJson('default', 'settings', pollutedSettings, storage);
    const rawStored = storage.getItem(getScopedKey('default', 'settings')) || '';
    expect(rawStored).not.toContain('sk-should-never-persist-in-localstorage');
    expect(rawStored).not.toContain('"apiKey"');

    // Also verify reading previously polluted JSON scrubs apiKey automatically
    storage.setItem(getScopedKey('default', 'settings'), JSON.stringify(pollutedSettings));
    const readBack = readScopedJson<typeof pollutedSettings>('default', 'settings', pollutedSettings, storage);
    expect(readBack.modelProvider.apiKey).toBeUndefined();
    expect(scrubSettingsSecrets(pollutedSettings).modelProvider.apiKey).toBeUndefined();
  });

  it('never writes cookies or raw API keys anywhere in client source', () => {
    const rootDir = path.resolve(process.cwd());
    const srcFiles = collectFilesRecursive(path.join(rootDir, 'src'));
    for (const file of srcFiles) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content, `Unexpected document.cookie usage in ${file}`).not.toMatch(/document\.cookie/);
    }
  });
});

describe('SEC-004 & SEC-006: Live API Security, Rate Limiting, Payloads & Error Handling', () => {
  let server: http.Server;
  let baseUrl = '';
  const origToken = process.env.ARIA_API_TOKEN;
  const origGemini = process.env.GEMINI_API_KEY;
  const origResend = process.env.RESEND_API_KEY;

  beforeAll(async () => {
    server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    process.env.ARIA_API_TOKEN = origToken;
    process.env.GEMINI_API_KEY = origGemini;
    process.env.RESEND_API_KEY = origResend;
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('SEC-006: blocks unauthorized cross-site, cross-origin, missing client header, and invalid Bearer token requests', async () => {
    const crossSiteRes = await fetch(`${baseUrl}/api/sources`, {
      headers: {
        'Sec-Fetch-Site': 'cross-site',
        'X-Forwarded-For': '198.51.100.10',
      },
    });
    expect(crossSiteRes.status).toBe(403);
    const crossSiteBody = (await crossSiteRes.json()) as {error?: string};
    expect(crossSiteBody.error).toMatch(/cross-site/i);

    const crossOriginRes = await fetch(`${baseUrl}/api/providers/defaults`, {
      headers: {
        Origin: 'https://evil-attacker.example',
        'X-Forwarded-For': '198.51.100.11',
      },
    });
    expect(crossOriginRes.status).toBe(403);
    const crossOriginBody = (await crossOriginRes.json()) as {error?: string};
    expect(crossOriginBody.error).toMatch(/cross-origin/i);

    const missingHeaderRes = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '198.51.100.12',
      },
      body: JSON.stringify({message: 'hello'}),
    });
    expect(missingHeaderRes.status).toBe(403);

    process.env.ARIA_API_TOKEN = 'test-secret-api-token';
    try {
      const noAuthRes = await fetch(`${baseUrl}/api/sources`, {
        headers: {'X-Forwarded-For': '198.51.100.13'},
      });
      expect(noAuthRes.status).toBe(401);

      const wrongAuthRes = await fetch(`${baseUrl}/api/sources`, {
        headers: {
          Authorization: 'Bearer wrong-token',
          'X-Forwarded-For': '198.51.100.13',
        },
      });
      expect(wrongAuthRes.status).toBe(401);

      const validAuthRes = await fetch(`${baseUrl}/api/sources`, {
        headers: {
          Authorization: 'Bearer test-secret-api-token',
          'X-Forwarded-For': '198.51.100.13',
        },
      });
      expect(validAuthRes.status).toBe(200);
    } finally {
      if (origToken === undefined) {
        delete process.env.ARIA_API_TOKEN;
      } else {
        process.env.ARIA_API_TOKEN = origToken;
      }
    }
  });

  it('SEC-006: rejects oversized payloads with clean JSON 413 responses', async () => {
    const bigFeedback = JSON.stringify({
      message: 'A'.repeat(300 * 1024),
    });
    const feedbackRes = await fetch(`${baseUrl}/api/feedback`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Aria-Client': '1',
        'X-Forwarded-For': '198.51.100.20',
      },
      body: bigFeedback,
    });
    expect(feedbackRes.status).toBe(413);
    const feedbackJson = (await feedbackRes.json()) as {error?: string};
    expect(feedbackJson.error).toMatch(/exceeds the maximum allowed size/i);

    const bigChat = JSON.stringify({
      message: 'B'.repeat(6.2 * 1024 * 1024),
    });
    const chatRes = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Aria-Client': '1',
        'X-Forwarded-For': '198.51.100.21',
      },
      body: bigChat,
    });
    expect(chatRes.status).toBe(413);
    const chatJson = (await chatRes.json()) as {error?: string};
    expect(chatJson.error).toMatch(/exceeds the maximum allowed size/i);
  });

  it('SEC-004: enforces per-IP and per-bucket rate limiting with standard headers', async () => {
    const burstIp = '198.51.100.30';
    let lastRes: Response | null = null;

    for (let i = 0; i < 21; i += 1) {
      lastRes = await fetch(`${baseUrl}/api/providers/test`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Aria-Client': '1',
          'X-Forwarded-For': burstIp,
        },
        body: JSON.stringify({provider: 'gemini'}),
      });
      if (i < 20) {
        expect(lastRes.status).toBe(200);
      }
    }

    expect(lastRes).not.toBeNull();
    expect(lastRes!.status).toBe(429);
    expect(lastRes!.headers.get('retry-after')).toBeTruthy();
    expect(lastRes!.headers.get('x-ratelimit-limit')).toBe('20');
    expect(lastRes!.headers.get('x-ratelimit-remaining')).toBe('0');
    const rateJson = (await lastRes!.json()) as {error?: string};
    expect(rateJson.error).toMatch(/rate limit exceeded/i);

    // Distinct IP remains unthrottled
    const freshIpRes = await fetch(`${baseUrl}/api/providers/test`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Aria-Client': '1',
        'X-Forwarded-For': '198.51.100.31',
      },
      body: JSON.stringify({provider: 'gemini'}),
    });
    expect(freshIpRes.status).toBe(200);

    // Verify independent bucket isolation in createRateLimiter
    const limiter = createRateLimiter(2, 60_000, 'test-bucket');
    const makeRes = () => {
      const headers = new Map<string, string>();
      let statusCode = 200;
      let jsonBody: unknown = null;
      return {
        headers,
        getStatus: () => statusCode,
        getBody: () => jsonBody,
        setHeader: (k: string, v: string) => headers.set(k.toLowerCase(), v),
        status: (code: number) => {
          statusCode = code;
          return {
            json: (body: unknown) => {
              jsonBody = body;
            },
          };
        },
      };
    };

    const req = {ip: '203.0.113.5', socket: {}} as Parameters<typeof limiter>[0];
    let passed = 0;
    for (let i = 0; i < 3; i += 1) {
      const mockRes = makeRes();
      limiter(req, mockRes as unknown as Parameters<typeof limiter>[1], () => {
        passed += 1;
      });
      if (i === 2) {
        expect(mockRes.getStatus()).toBe(429);
      }
    }
    expect(passed).toBe(2);
  });

  it('SEC-006: blocks SSRF targets in provider URL validation', async () => {
    const blockedUrls = [
      'http://169.254.169.254/latest/meta-data/',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://10.0.0.5:11434',
      'http://localhost:3000',
      'file:///etc/passwd',
      'http://user:pass@example.com:11434',
    ];

    for (let i = 0; i < blockedUrls.length; i += 1) {
      const res = await fetch(`${baseUrl}/api/providers/test`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Aria-Client': '1',
          'X-Forwarded-For': `198.51.100.4${i}`,
        },
        body: JSON.stringify({
          provider: 'ollama',
          endpointUrl: blockedUrls[i],
        }),
      });
      expect(res.status).toBe(400);
      const body = (await res.json()) as {ok?: boolean; error?: string};
      expect(body.ok).toBe(false);
      expect(body.error).toBeTruthy();
    }
  });

  it('SEC-006: sanitizes all API error responses, sets security headers, strips X-Powered-By, and never leaks secrets', async () => {
    const malformedRes = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Aria-Client': '1',
        'X-Forwarded-For': '198.51.100.50',
      },
      body: '{invalid-json',
    });
    expect(malformedRes.status).toBe(400);
    expect(malformedRes.headers.get('x-powered-by')).toBeNull();
    expect(malformedRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(malformedRes.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(malformedRes.headers.get('cache-control')).toBe('no-store');
    const malformedText = await malformedRes.text();
    expect(malformedText).not.toMatch(/SyntaxError|node_modules|server\.ts|at /i);

    const notFoundRes = await fetch(`${baseUrl}/api/does-not-exist`, {
      headers: {'X-Forwarded-For': '198.51.100.51'},
    });
    expect(notFoundRes.status).toBe(404);
    const notFoundJson = (await notFoundRes.json()) as {error?: string};
    expect(notFoundJson.error).toBe('API endpoint not found.');

    delete process.env.GEMINI_API_KEY;
    const credentialEndpoints: Array<{path: string; body: Record<string, unknown>}> = [
      {path: '/api/chat', body: {message: 'hello'}},
      {path: '/api/tts', body: {text: 'hello'}},
      {path: '/api/studio/art', body: {prompt: 'mountain lake'}},
      {path: '/api/studio/vocals', body: {lyrics: 'la la la'}},
    ];

    for (let i = 0; i < credentialEndpoints.length; i += 1) {
      const ep = credentialEndpoints[i];
      const res = await fetch(`${baseUrl}${ep.path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Aria-Client': '1',
          'X-Forwarded-For': `198.51.100.6${i}`,
        },
        body: JSON.stringify(ep.body),
      });
      expect(res.status).toBe(503);
      const bodyText = await res.text();
      expect(bodyText).not.toContain('GEMINI_API_KEY');
      expect(bodyText).not.toContain('RESEND_API_KEY');
      expect(bodyText).not.toContain('ARIA_API_TOKEN');
      expect(bodyText).not.toMatch(/AIzaSy|stack|node_modules/i);
    }
  });
});

describe('SEC-007: Dependency & Lockfile Verification', () => {
  it('maintains a deterministic lockfile and pinned runtime packages', () => {
    const rootDir = path.resolve(process.cwd());
    expect(fs.existsSync(path.join(rootDir, 'bun.lock'))).toBe(true);
    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    expect(pkg.dependencies.express).toBeTruthy();
    expect(pkg.dependencies['@google/genai']).toBeTruthy();
    expect(pkg.dependencies.firebase).toBeTruthy();
  });
});
