import type {
  ChatMessage,
  CompanionSettings,
  GeneratedArtwork,
  GeneratedMusicTrack,
  KnowledgeNote,
  LocalMusicConfig,
  StructuredMemory,
} from '../types';
import {apiFetch} from './apiClient';

export interface StorageProfile {
  id: string;
  label: string;
  createdAt: number;
}

export interface ProfileRegistry {
  activeProfileId: string;
  profiles: StorageProfile[];
}

export interface WipeReport {
  localStorageKeysRemoved: number;
  sessionStorageCleared: boolean;
  indexedDbDatabasesCleared: number;
  cachesCleared: number;
  serverIndexesCleared: boolean;
}

export type StorageDomain =
  | 'settings'
  | 'messages'
  | 'study_messages'
  | 'study_prefs'
  | 'tech_messages'
  | 'tech_prefs'
  | 'memories'
  | 'knowledge'
  | 'studio_artworks'
  | 'studio_tracks'
  | 'studio_local_music'
  | 'beta_access';

const PROFILES_REGISTRY_KEY = 'aria_profiles_registry_v1';
const SCOPED_KEY_PREFIX = 'aria_v2_p_';
const DEFAULT_PROFILE_ID = 'default';

export const LEGACY_STORAGE_KEYS = {
  settings: 'aria_companion_settings_v1',
  messages: 'aria_companion_messages_v1',
  study_messages: 'aria_study_messages_v1',
  study_prefs: 'aria_study_prefs_v1',
  tech_messages: 'aria_tech_messages_v1',
  tech_prefs: 'aria_tech_prefs_v1',
  memories_v1: 'aria_companion_memories_v1',
  memories_v2: 'aria_companion_memories_v2',
  knowledge: 'aria_companion_knowledge_v1',
  studio_artworks: 'aria.studio.artworks.v1',
  studio_tracks: 'aria.studio.tracks.v1',
  studio_local_music: 'aria.studio.localMusic.v1',
} as const;

const KNOWN_INDEXED_DBS = [
  'aria-companion-db',
  'workbox-expiration',
  'workbox-background-sync',
  'firebaseLocalStorageDb',
  'firebase-heartbeat-database',
  'firebase-installations-database',
];

export function sanitizeProfileId(rawId: string): string {
  const cleaned = rawId.trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
  return cleaned || DEFAULT_PROFILE_ID;
}

export function getScopedKey(profileId: string, domain: StorageDomain): string {
  return `${SCOPED_KEY_PREFIX}${sanitizeProfileId(profileId)}_${domain}`;
}

function getBrowserStorage(kind: 'local' | 'session' = 'local'): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return kind === 'local' ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}

export function loadProfileRegistry(storage: Storage | null = getBrowserStorage()): ProfileRegistry {
  const defaultRegistry: ProfileRegistry = {
    activeProfileId: DEFAULT_PROFILE_ID,
    profiles: [{id: DEFAULT_PROFILE_ID, label: 'Primary', createdAt: Date.now()}],
  };
  if (!storage) return defaultRegistry;

  try {
    const raw = storage.getItem(PROFILES_REGISTRY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ProfileRegistry>;
      const profiles = Array.isArray(parsed.profiles)
        ? parsed.profiles.filter(
            (p): p is StorageProfile =>
              Boolean(p && typeof p.id === 'string' && typeof p.label === 'string')
          )
        : [];
      if (profiles.length > 0) {
        const activeId =
          typeof parsed.activeProfileId === 'string' &&
          profiles.some((p) => p.id === parsed.activeProfileId)
            ? parsed.activeProfileId
            : profiles[0].id;
        return {activeProfileId: activeId, profiles};
      }
    }
  } catch {
    // Fall back to default registry
  }

  return defaultRegistry;
}

export function saveProfileRegistry(
  registry: ProfileRegistry,
  storage: Storage | null = getBrowserStorage()
): void {
  if (!storage) return;
  try {
    storage.setItem(PROFILES_REGISTRY_KEY, JSON.stringify(registry));
  } catch {
    // Ignore quota errors
  }
}

/**
 * Migrates legacy unscoped localStorage keys once into the default profile's
 * isolated namespace and removes the old unscoped keys so records are never
 * shared across profiles.
 */
export function migrateLegacyKeysToDefaultProfile(
  storage: Storage | null = getBrowserStorage()
): void {
  if (!storage) return;
  try {
    const map: Array<{legacy: string; domain: StorageDomain}> = [
      {legacy: LEGACY_STORAGE_KEYS.settings, domain: 'settings'},
      {legacy: LEGACY_STORAGE_KEYS.messages, domain: 'messages'},
      {legacy: LEGACY_STORAGE_KEYS.study_messages, domain: 'study_messages'},
      {legacy: LEGACY_STORAGE_KEYS.study_prefs, domain: 'study_prefs'},
      {legacy: LEGACY_STORAGE_KEYS.tech_messages, domain: 'tech_messages'},
      {legacy: LEGACY_STORAGE_KEYS.tech_prefs, domain: 'tech_prefs'},
      {legacy: LEGACY_STORAGE_KEYS.memories_v2, domain: 'memories'},
      {legacy: LEGACY_STORAGE_KEYS.knowledge, domain: 'knowledge'},
      {legacy: LEGACY_STORAGE_KEYS.studio_artworks, domain: 'studio_artworks'},
      {legacy: LEGACY_STORAGE_KEYS.studio_tracks, domain: 'studio_tracks'},
      {legacy: LEGACY_STORAGE_KEYS.studio_local_music, domain: 'studio_local_music'},
    ];

    for (const item of map) {
      const legacyVal = storage.getItem(item.legacy);
      const scopedKey = getScopedKey(DEFAULT_PROFILE_ID, item.domain);
      if (legacyVal !== null && storage.getItem(scopedKey) === null) {
        storage.setItem(scopedKey, legacyVal);
      }
      if (legacyVal !== null) {
        storage.removeItem(item.legacy);
      }
    }

    // Handle legacy v1 memories if v2 wasn't present
    const v1Raw = storage.getItem(LEGACY_STORAGE_KEYS.memories_v1);
    if (v1Raw !== null) {
      const scopedMemKey = getScopedKey(DEFAULT_PROFILE_ID, 'memories');
      if (storage.getItem(scopedMemKey) === null) {
        try {
          const parsed = JSON.parse(v1Raw) as Array<{id?: string; text?: string; createdAt?: number}>;
          if (Array.isArray(parsed) && parsed.length > 0) {
            const converted: StructuredMemory[] = parsed.map((entry, idx) => ({
              id: entry.id || `m-migrated-${idx}-${Date.now()}`,
              type: 'personal',
              topic: (entry.text || 'Core User Memory').slice(0, 32).trim(),
              content: entry.text || '',
              dateCollected: new Date(entry.createdAt || Date.now()).toISOString().slice(0, 10),
              createdAt: entry.createdAt || Date.now(),
              confidence: 0.95,
              verified: true,
              tags: ['personal', 'migrated'],
            }));
            storage.setItem(scopedMemKey, JSON.stringify(converted));
          }
        } catch {
          // Ignore malformed legacy v1
        }
      }
      storage.removeItem(LEGACY_STORAGE_KEYS.memories_v1);
    }
  } catch {
    // Ignore storage access errors
  }
}

export function createIsolatedProfile(
  label: string,
  storage: Storage | null = getBrowserStorage()
): {registry: ProfileRegistry; newProfile: StorageProfile} {
  const current = loadProfileRegistry(storage);
  const cleanLabel = label.trim().slice(0, 32) || `Profile ${current.profiles.length + 1}`;
  const slug = cleanLabel
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 16);
  const suffix = Math.random().toString(36).slice(2, 7);
  const id = sanitizeProfileId(`${slug || 'user'}_${suffix}`);
  const newProfile: StorageProfile = {
    id,
    label: cleanLabel,
    createdAt: Date.now(),
  };
  const registry: ProfileRegistry = {
    activeProfileId: id,
    profiles: [...current.profiles, newProfile],
  };
  saveProfileRegistry(registry, storage);
  return {registry, newProfile};
}

export function switchIsolatedProfile(
  profileId: string,
  storage: Storage | null = getBrowserStorage()
): ProfileRegistry {
  const current = loadProfileRegistry(storage);
  const target = current.profiles.find((p) => p.id === profileId);
  if (!target) return current;
  const next: ProfileRegistry = {
    ...current,
    activeProfileId: target.id,
  };
  saveProfileRegistry(next, storage);
  return next;
}

export function scrubSettingsSecrets<T>(value: T): T {
  if (!value || typeof value !== 'object') return value;
  const copy = {...(value as Record<string, unknown>)};
  if (copy.modelProvider && typeof copy.modelProvider === 'object') {
    const providerCopy = {...(copy.modelProvider as Record<string, unknown>)};
    if ('apiKey' in providerCopy) {
      delete providerCopy.apiKey;
    }
    copy.modelProvider = providerCopy;
  }
  return copy as T;
}

export function readScopedJson<T>(
  profileId: string,
  domain: StorageDomain,
  fallback: T,
  storage: Storage | null = getBrowserStorage()
): T {
  if (!storage) return fallback;
  try {
    const raw = storage.getItem(getScopedKey(profileId, domain));
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as T;
    return domain === 'settings' ? scrubSettingsSecrets(parsed) : parsed;
  } catch {
    return fallback;
  }
}

export function writeScopedJson(
  profileId: string,
  domain: StorageDomain,
  value: unknown,
  storage: Storage | null = getBrowserStorage()
): void {
  if (!storage) return;
  try {
    const safeValue = domain === 'settings' ? scrubSettingsSecrets(value) : value;
    storage.setItem(getScopedKey(profileId, domain), JSON.stringify(safeValue));
  } catch {
    // Ignore quota errors
  }
}

export function writeScopedMessages(
  profileId: string,
  domain: 'messages' | 'study_messages' | 'tech_messages',
  list: ChatMessage[],
  storage: Storage | null = getBrowserStorage()
): void {
  if (!storage) return;
  const key = getScopedKey(profileId, domain);
  const recent = list.slice(-120);
  const trimmed = recent.map((msg, idx) =>
    msg.images && idx < recent.length - 6 ? {...msg, images: undefined} : msg
  );
  try {
    storage.setItem(key, JSON.stringify(trimmed));
  } catch {
    try {
      const textOnly = recent.map((msg) => (msg.images ? {...msg, images: undefined} : msg));
      storage.setItem(key, JSON.stringify(textOnly));
    } catch {
      // Ignore quota failures
    }
  }
}

const ALL_DOMAINS: StorageDomain[] = [
  'settings',
  'messages',
  'study_messages',
  'study_prefs',
  'tech_messages',
  'tech_prefs',
  'memories',
  'knowledge',
  'studio_artworks',
  'studio_tracks',
  'studio_local_music',
  'beta_access',
];

export function wipeProfileLocalStorage(
  profileId: string,
  storage: Storage | null = getBrowserStorage()
): number {
  if (!storage) return 0;
  let removed = 0;
  for (const domain of ALL_DOMAINS) {
    const key = getScopedKey(profileId, domain);
    if (storage.getItem(key) !== null) {
      storage.removeItem(key);
      removed += 1;
    }
  }
  return removed;
}

export function listAllAriaLocalStorageKeys(storage: Storage | null = getBrowserStorage()): string[] {
  if (!storage) return [];
  const keys: string[] = [];
  const legacyValues = new Set<string>(Object.values(LEGACY_STORAGE_KEYS));
  for (let i = 0; i < storage.length; i += 1) {
    const k = storage.key(i);
    if (!k) continue;
    if (
      k.startsWith(SCOPED_KEY_PREFIX) ||
      k.startsWith('aria_') ||
      k.startsWith('aria.') ||
      k.startsWith('firebase:') ||
      legacyValues.has(k)
    ) {
      keys.push(k);
    }
  }
  return keys;
}

function deleteIndexedDbDatabase(idb: IDBFactory, name: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const req = idb.deleteDatabase(name);
      req.onsuccess = () => resolve(true);
      req.onerror = () => resolve(false);
      req.onblocked = () => resolve(true);
    } catch {
      resolve(false);
    }
  });
}

/**
 * Permanently clears all Aria records across localStorage, sessionStorage,
 * IndexedDB, Service Worker Cache Storage, and optionally server-side
 * autonomous/self-training memory indexes.
 */
export async function wipeAllAriaData(options?: {
  localStorageRef?: Storage | null;
  sessionStorageRef?: Storage | null;
  indexedDbRef?: IDBFactory | null;
  cacheStorageRef?: CacheStorage | null;
  includeServerIndexes?: boolean;
}): Promise<WipeReport> {
  const local = options?.localStorageRef ?? getBrowserStorage('local');
  const session = options?.sessionStorageRef ?? getBrowserStorage('session');
  const idb =
    options?.indexedDbRef ??
    (typeof window !== 'undefined' && 'indexedDB' in window ? window.indexedDB : null);
  const cacheApi =
    options?.cacheStorageRef ??
    (typeof window !== 'undefined' && 'caches' in window ? window.caches : null);

  let localStorageKeysRemoved = 0;
  if (local) {
    const keys = listAllAriaLocalStorageKeys(local);
    for (const key of keys) {
      local.removeItem(key);
      localStorageKeysRemoved += 1;
    }
    // Also remove any lingering legacy keys directly
    for (const legacyKey of Object.values(LEGACY_STORAGE_KEYS)) {
      if (local.getItem(legacyKey) !== null) {
        local.removeItem(legacyKey);
        localStorageKeysRemoved += 1;
      }
    }
  }

  let sessionStorageCleared = false;
  if (session) {
    try {
      session.clear();
      sessionStorageCleared = true;
    } catch {
      sessionStorageCleared = false;
    }
  }

  let indexedDbDatabasesCleared = 0;
  if (idb) {
    const dbNames = new Set<string>(KNOWN_INDEXED_DBS);
    try {
      const idbWithList = idb as IDBFactory & {
        databases?: () => Promise<Array<{name?: string}>>;
      };
      if (typeof idbWithList.databases === 'function') {
        const listed = await idbWithList.databases();
        for (const entry of listed) {
          if (entry?.name) dbNames.add(entry.name);
        }
      }
    } catch {
      // Fall back to known DB names
    }
    for (const name of dbNames) {
      const ok = await deleteIndexedDbDatabase(idb, name);
      if (ok) indexedDbDatabasesCleared += 1;
    }
  }

  let cachesCleared = 0;
  if (cacheApi) {
    try {
      const names = await cacheApi.keys();
      for (const name of names) {
        const deleted = await cacheApi.delete(name);
        if (deleted) cachesCleared += 1;
      }
    } catch {
      // Ignore cache API errors
    }
  }

  let serverIndexesCleared = false;
  if (options?.includeServerIndexes !== false && typeof fetch === 'function') {
    try {
      const [autoRes, trainRes] = await Promise.allSettled([
        apiFetch('/api/autonomous/clear', {method: 'POST'}),
        apiFetch('/api/self-train/clear', {method: 'POST'}),
      ]);
      serverIndexesCleared =
        autoRes.status === 'fulfilled' &&
        autoRes.value.ok &&
        trainRes.status === 'fulfilled' &&
        trainRes.value.ok;
    } catch {
      serverIndexesCleared = false;
    }
  }

  return {
    localStorageKeysRemoved,
    sessionStorageCleared,
    indexedDbDatabasesCleared,
    cachesCleared,
    serverIndexesCleared,
  };
}

export interface ProfileSnapshot {
  settings: Partial<CompanionSettings>;
  messages: ChatMessage[];
  studyMessages: ChatMessage[];
  techMessages: ChatMessage[];
  memories: StructuredMemory[];
  knowledgeNotes: KnowledgeNote[];
  studioArtworks: GeneratedArtwork[];
  studioTracks: GeneratedMusicTrack[];
  studioLocalMusic?: LocalMusicConfig;
}
