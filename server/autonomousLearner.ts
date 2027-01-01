import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import {
  DiscoveredDataset,
  DiscoveredPaper,
  RandomWikiDiscovery,
  extractCuriosityFollowUps,
} from './datasetDiscovery';

export type AutoNoteOrigin =
  | 'autonomous-dataset'
  | 'autonomous-paper'
  | 'autonomous-discovery'
  | 'autonomous-random-wiki'
  | 'autonomous-news'
  | 'autonomous-curiosity'
  | 'autonomous-custom';

export interface AutoLearnedNote {
  id: string;
  topic: string;
  category: string;
  summary: string;
  keyPoints: string[];
  sources: Array<{title: string; url: string; source: string}>;
  confidence: number;
  verified: boolean;
  license: string;
  dateCollected: string;
  contentHash: string;
  learnedAt: number;
  origin: AutoNoteOrigin;
}

export interface AutonomousConfig {
  enabled: boolean;
  intervalMinutes: number;
  customTopics: string[];
}

export interface AutonomousStatus {
  enabled: boolean;
  running: boolean;
  intervalMinutes: number;
  currentTopic: string | null;
  lastRunAt: number | null;
  nextRunAt: number | null;
  lastError: string | null;
  totalLearned: number;
  customTopics: string[];
  learnedCount: number;
  discoveredDatasetsCount: number;
  discoveredQueueCount: number;
  discoveredDatasets: DiscoveredDataset[];
  recentNotes: AutoLearnedNote[];
}

interface PersistedState {
  enabled: boolean;
  intervalMinutes: number;
  customTopics: string[];
  totalLearned: number;
  cursorIndex: number;
  lastRunAt: number | null;
  notes: AutoLearnedNote[];
  discoveredDatasets: DiscoveredDataset[];
  discoveredQueue: string[];
}

export interface SynthesizedWebResult {
  topic: string;
  category: string;
  summary: string;
  keyPoints: string[];
  confidence: number;
  verified: boolean;
  license: string;
  dateCollected: string;
  contentHash: string;
  sources: Array<{title: string; url: string; source: string}>;
}

export interface AutonomousDependencies {
  learnTopic: (query: string, categoryHint?: string, url?: string) => Promise<SynthesizedWebResult>;
  fetchFreshHeadlines: () => Promise<Array<{title: string; url: string; source: string; topic: string}>>;
  fetchOpenDatasets?: () => Promise<DiscoveredDataset[]>;
  fetchRecentPapers?: () => Promise<DiscoveredPaper[]>;
  fetchRandomWiki?: () => Promise<RandomWikiDiscovery | null>;
}

const DATA_DIR = path.resolve(process.cwd(), '.aria-data');
const STATE_FILE = path.join(DATA_DIR, 'autonomous-library.json');
const MAX_STORED_NOTES = 250;
const MAX_DATASETS = 120;
const MAX_DISCOVERED_QUEUE = 60;
const MIN_INTERVAL_MIN = 2;
const MAX_INTERVAL_MIN = 120;

const FALLBACK_TOPICS: Array<{topic: string; category: string}> = [
  {topic: 'How modern microprocessors and GPUs work', category: 'Tech & Computing'},
  {topic: 'Large language models and transformer architecture', category: 'AI & Training'},
  {topic: 'CRISPR gene editing and biotechnology', category: 'Science & Space'},
  {topic: 'Zero-trust cybersecurity architecture', category: 'Tech & Computing'},
  {topic: 'James Webb Space Telescope discoveries', category: 'Science & Space'},
  {topic: 'Quantum mechanics fundamentals', category: 'Science & Space'},
  {topic: 'Circadian rhythm and sleep science', category: 'Health & Medicine'},
  {topic: 'SQL database indexing and query optimization', category: 'Tech & Computing'},
];

function normalizeKey(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function clampInterval(minutes: unknown): number {
  const num = Number(minutes);
  if (!Number.isFinite(num)) return 15;
  return Math.max(MIN_INTERVAL_MIN, Math.min(MAX_INTERVAL_MIN, Math.round(num)));
}

function loadState(): PersistedState {
  const fallback: PersistedState = {
    enabled: true,
    intervalMinutes: 15,
    customTopics: [],
    totalLearned: 0,
    cursorIndex: 0,
    lastRunAt: null,
    notes: [],
    discoveredDatasets: [],
    discoveredQueue: [],
  };
  try {
    if (!fs.existsSync(STATE_FILE)) return fallback;
    const raw = fs.readFileSync(STATE_FILE, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<PersistedState>;
    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : true,
      intervalMinutes: clampInterval(parsed.intervalMinutes ?? 15),
      customTopics: Array.isArray(parsed.customTopics)
        ? parsed.customTopics.filter((t): t is string => typeof t === 'string' && t.trim().length > 0).slice(0, 40)
        : [],
      totalLearned: Number.isFinite(parsed.totalLearned) ? Number(parsed.totalLearned) : 0,
      cursorIndex: Number.isFinite(parsed.cursorIndex) ? Number(parsed.cursorIndex) : 0,
      lastRunAt: typeof parsed.lastRunAt === 'number' ? parsed.lastRunAt : null,
      notes: Array.isArray(parsed.notes) ? parsed.notes.slice(0, MAX_STORED_NOTES) : [],
      discoveredDatasets: Array.isArray(parsed.discoveredDatasets)
        ? parsed.discoveredDatasets.slice(0, MAX_DATASETS)
        : [],
      discoveredQueue: Array.isArray(parsed.discoveredQueue)
        ? parsed.discoveredQueue.filter((q): q is string => typeof q === 'string' && q.trim().length > 0).slice(0, MAX_DISCOVERED_QUEUE)
        : [],
    };
  } catch {
    return fallback;
  }
}

function saveState(state: PersistedState): void {
  try {
    fs.mkdirSync(DATA_DIR, {recursive: true});
    const tmp = `${STATE_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf-8');
    fs.renameSync(tmp, STATE_FILE);
  } catch {
    // Non-fatal in read-only or restricted environments
  }
}

export class AutonomousWebLearner {
  private state: PersistedState;
  private deps: AutonomousDependencies;
  private running = false;
  private scanningDatasets = false;
  private currentTopic: string | null = null;
  private lastError: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private nextRunAt: number | null = null;
  private turnCounter = 0;

  constructor(deps: AutonomousDependencies) {
    this.deps = deps;
    this.state = loadState();
  }

  public start(): void {
    this.scheduleNext(20_000); // Gentle initial delay after server boot
  }

  public stop(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.nextRunAt = null;
  }

  private scheduleNext(overrideDelayMs?: number): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.state.enabled) {
      this.nextRunAt = null;
      return;
    }
    const delayMs = overrideDelayMs ?? this.state.intervalMinutes * 60 * 1000;
    this.nextRunAt = Date.now() + delayMs;
    this.timer = setTimeout(() => {
      void this.runCycle().finally(() => {
        this.scheduleNext();
      });
    }, delayMs);
    if (typeof this.timer.unref === 'function') {
      this.timer.unref();
    }
  }

  public updateConfig(patch: Partial<AutonomousConfig>): AutonomousStatus {
    if (typeof patch.enabled === 'boolean') {
      this.state.enabled = patch.enabled;
    }
    if (patch.intervalMinutes !== undefined) {
      this.state.intervalMinutes = clampInterval(patch.intervalMinutes);
    }
    if (Array.isArray(patch.customTopics)) {
      const deduped: string[] = [];
      const seen = new Set<string>();
      for (const raw of patch.customTopics) {
        if (typeof raw !== 'string') continue;
        const cleaned = raw.trim().slice(0, 120);
        const key = normalizeKey(cleaned);
        if (cleaned && key && !seen.has(key)) {
          seen.add(key);
          deduped.push(cleaned);
        }
        if (deduped.length >= 40) break;
      }
      this.state.customTopics = deduped;
    }
    saveState(this.state);
    this.scheduleNext(this.state.enabled ? this.state.intervalMinutes * 60 * 1000 : undefined);
    return this.getStatus();
  }

  public getStatus(sinceMs = 0): AutonomousStatus {
    const recentNotes = sinceMs > 0
      ? this.state.notes.filter((n) => n.learnedAt > sinceMs)
      : this.state.notes.slice(0, 20);
    return {
      enabled: this.state.enabled,
      running: this.running || this.scanningDatasets,
      intervalMinutes: this.state.intervalMinutes,
      currentTopic: this.currentTopic,
      lastRunAt: this.state.lastRunAt,
      nextRunAt: this.nextRunAt,
      lastError: this.lastError,
      totalLearned: this.state.totalLearned,
      customTopics: this.state.customTopics,
      learnedCount: this.state.notes.length,
      discoveredDatasetsCount: this.state.discoveredDatasets.length,
      discoveredQueueCount: this.state.discoveredQueue.length,
      discoveredDatasets: this.state.discoveredDatasets.slice(0, 20),
      recentNotes,
    };
  }

  public getNotesForPrompt(limit = 12): AutoLearnedNote[] {
    return this.state.notes.slice(0, limit);
  }

  public getAllNotes(): AutoLearnedNote[] {
    return this.state.notes;
  }

  public getDiscoveredDatasets(limit = 30): DiscoveredDataset[] {
    return this.state.discoveredDatasets.slice(0, limit);
  }

  public deleteNote(id: string): boolean {
    const before = this.state.notes.length;
    this.state.notes = this.state.notes.filter((n) => n.id !== id);
    if (this.state.notes.length !== before) {
      saveState(this.state);
      return true;
    }
    return false;
  }

  public clearNotes(): void {
    this.state.notes = [];
    this.state.discoveredDatasets = [];
    this.state.discoveredQueue = [];
    this.state.totalLearned = 0;
    this.state.cursorIndex = 0;
    this.state.lastRunAt = null;
    this.lastError = null;
    saveState(this.state);
  }

  private mergeDiscoveredDatasets(incoming: DiscoveredDataset[]): number {
    if (incoming.length === 0) return 0;
    const seen = new Set(this.state.discoveredDatasets.map((d) => d.id.toLowerCase()));
    let added = 0;
    const fresh: DiscoveredDataset[] = [];
    for (const item of incoming) {
      const key = item.id.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      fresh.push(item);
      added += 1;
    }
    if (fresh.length > 0) {
      this.state.discoveredDatasets = [...fresh, ...this.state.discoveredDatasets].slice(0, MAX_DATASETS);
      saveState(this.state);
    }
    return added;
  }

  public async discoverDatasetsNow(): Promise<{added: number; total: number}> {
    if (!this.deps.fetchOpenDatasets || this.scanningDatasets) {
      return {added: 0, total: this.state.discoveredDatasets.length};
    }
    this.scanningDatasets = true;
    this.currentTopic = 'Scanning open training datasets on the web';
    try {
      const found = await this.deps.fetchOpenDatasets();
      const added = this.mergeDiscoveredDatasets(found);
      this.state.lastRunAt = Date.now();
      saveState(this.state);
      return {added, total: this.state.discoveredDatasets.length};
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : 'Dataset discovery failed.';
      return {added: 0, total: this.state.discoveredDatasets.length};
    } finally {
      this.scanningDatasets = false;
      this.currentTopic = null;
    }
  }

  private enqueueFollowUps(topic: string, text: string): void {
    const candidates = extractCuriosityFollowUps(topic, text, 3);
    if (candidates.length === 0) return;
    const existing = new Set(this.state.discoveredQueue.map(normalizeKey));
    let changed = false;
    for (const phrase of candidates) {
      const key = normalizeKey(phrase);
      if (!key || existing.has(key) || this.hasDuplicate(phrase)) continue;
      this.state.discoveredQueue.push(phrase);
      existing.add(key);
      changed = true;
    }
    if (changed) {
      this.state.discoveredQueue = this.state.discoveredQueue.slice(-MAX_DISCOVERED_QUEUE);
    }
  }

  private hasDuplicate(topic: string, url?: string, contentHash?: string): boolean {
    const topicKey = normalizeKey(topic);
    const urlNorm = url ? url.replace(/\/+$/, '').toLowerCase() : '';
    return this.state.notes.some((n) => {
      if (contentHash && n.contentHash === contentHash) return true;
      if (topicKey && normalizeKey(n.topic) === topicKey) return true;
      if (urlNorm && n.sources.some((s) => s.url.replace(/\/+$/, '').toLowerCase() === urlNorm)) {
        return true;
      }
      return false;
    });
  }

  private async pickNextTarget(): Promise<{
    query: string;
    category?: string;
    url?: string;
    origin: AutoNoteOrigin;
    dataset?: DiscoveredDataset;
    directSummary?: string;
  } | null> {
    this.turnCounter += 1;
    const slot = this.turnCounter % 4;

    // Slot 1 (and whenever dataset catalog is thin): Autonomously scrape open AI training datasets
    if ((slot === 1 || this.state.discoveredDatasets.length === 0) && this.deps.fetchOpenDatasets) {
      try {
        let unlearned = this.state.discoveredDatasets.find((d) => !d.learned);
        if (!unlearned) {
          const found = await this.deps.fetchOpenDatasets();
          this.mergeDiscoveredDatasets(found);
          unlearned = this.state.discoveredDatasets.find((d) => !d.learned);
        }
        if (unlearned) {
          return {
            query: `${unlearned.name} (${unlearned.source} ${unlearned.task} dataset)`,
            url: unlearned.url,
            category: `Training Dataset · ${unlearned.task}`,
            origin: 'autonomous-dataset',
            dataset: unlearned,
            directSummary: unlearned.summary,
          };
        }
      } catch {
        // Continue to next discovery engine
      }
    }

    // Slot 2: Autonomously discover recent AI/ML papers & benchmarks from arXiv
    if (slot === 2 && this.deps.fetchRecentPapers) {
      try {
        const papers = await this.deps.fetchRecentPapers();
        for (const p of papers) {
          if (!this.hasDuplicate(p.title, p.url)) {
            return {
              query: p.title,
              url: p.url,
              category: 'AI Research & Papers',
              origin: 'autonomous-paper',
              directSummary: p.summary,
            };
          }
        }
      } catch {
        // Continue to next discovery engine
      }
    }

    // Slot 3: Self-directed exploration (follow-up concepts Aria found OR random Wikipedia article)
    if (slot === 3) {
      while (this.state.discoveredQueue.length > 0) {
        const nextConcept = this.state.discoveredQueue.shift();
        if (nextConcept && !this.hasDuplicate(nextConcept)) {
          return {
            query: nextConcept,
            category: 'Self-Discovered Topic',
            origin: 'autonomous-discovery',
          };
        }
      }
      if (this.deps.fetchRandomWiki) {
        try {
          const wiki = await this.deps.fetchRandomWiki();
          if (wiki && !this.hasDuplicate(wiki.title, wiki.url)) {
            return {
              query: wiki.title,
              url: wiki.url,
              category: 'Open Web Exploration',
              origin: 'autonomous-random-wiki',
              directSummary: wiki.summary,
            };
          }
        } catch {
          // Continue
        }
      }
    }

    // Slot 0: Live global news OR custom interest if the user added one
    if (this.state.customTopics.length > 0) {
      for (const custom of this.state.customTopics) {
        if (!this.hasDuplicate(custom)) {
          return {
            query: custom,
            category: 'Custom Interest',
            origin: 'autonomous-custom',
          };
        }
      }
    }

    try {
      const headlines = await this.deps.fetchFreshHeadlines();
      for (const h of headlines) {
        if (!this.hasDuplicate(h.title, h.url)) {
          return {
            query: h.title,
            url: h.url,
            category: `Current Events · ${h.topic.charAt(0).toUpperCase()}${h.topic.slice(1)}`,
            origin: 'autonomous-news',
          };
        }
      }
    } catch {
      // Fall through
    }

    // Secondary fallback: try random Wikipedia if news was already read
    if (this.deps.fetchRandomWiki) {
      try {
        const wiki = await this.deps.fetchRandomWiki();
        if (wiki && !this.hasDuplicate(wiki.title, wiki.url)) {
          return {
            query: wiki.title,
            url: wiki.url,
            category: 'Open Web Exploration',
            origin: 'autonomous-random-wiki',
            directSummary: wiki.summary,
          };
        }
      } catch {
        // Fall through
      }
    }

    // Last-resort fallback topics if all live APIs failed
    for (let i = 0; i < FALLBACK_TOPICS.length; i += 1) {
      const idx = (this.state.cursorIndex + i) % FALLBACK_TOPICS.length;
      const candidate = FALLBACK_TOPICS[idx];
      if (!this.hasDuplicate(candidate.topic)) {
        this.state.cursorIndex = (idx + 1) % FALLBACK_TOPICS.length;
        return {
          query: candidate.topic,
          category: candidate.category,
          origin: 'autonomous-curiosity',
        };
      }
    }

    return null;
  }

  public async runCycle(force = false): Promise<{started: boolean; note?: AutoLearnedNote; reason?: string}> {
    if (this.running) {
      return {started: false, reason: 'Already exploring the web right now.'};
    }
    if (!force && !this.state.enabled) {
      return {started: false, reason: 'Autonomous learning is paused.'};
    }

    this.running = true;
    this.lastError = null;

    try {
      const target = await this.pickNextTarget();
      if (!target) {
        this.lastError = 'No new web sources available right now.';
        return {started: false, reason: this.lastError};
      }

      this.currentTopic = target.query;
      let note: AutoLearnedNote | null = null;

      try {
        const learned = await this.deps.learnTopic(target.query, target.category, target.url);
        if (learned.summary && !this.hasDuplicate(learned.topic, learned.sources[0]?.url, learned.contentHash)) {
          const id = `auto-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
          note = {
            id,
            topic: learned.topic,
            category: learned.category || target.category || 'General Knowledge',
            summary: learned.summary,
            keyPoints: learned.keyPoints,
            sources: learned.sources,
            confidence: learned.confidence,
            verified: false,
            license: target.dataset?.license || learned.license,
            dateCollected: learned.dateCollected,
            contentHash: learned.contentHash,
            learnedAt: Date.now(),
            origin: target.origin,
          };
        }
      } catch (err) {
        // For live datasets / papers / random Wikipedia that returned structured metadata directly,
        // store the real scraped metadata cleanly even if scraping the HTML page was blocked.
        if (target.directSummary && target.url && !this.hasDuplicate(target.query, target.url)) {
          const contentHash = crypto
            .createHash('sha256')
            .update(`${target.query}|${target.directSummary}`)
            .digest('hex')
            .slice(0, 24);
          note = {
            id: `auto-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
            topic: target.dataset ? target.dataset.name : target.query.slice(0, 120),
            category: target.category || 'Open Web Discovery',
            summary: target.directSummary.slice(0, 600),
            keyPoints: target.dataset
              ? [
                  `Source: ${target.dataset.source}`,
                  `Primary task: ${target.dataset.task}`,
                  `License: ${target.dataset.license}`,
                  ...(target.dataset.downloads
                    ? [`Downloads / citations: ${target.dataset.downloads.toLocaleString()}`]
                    : []),
                ]
              : [`Discovered autonomously from ${target.origin.replace('autonomous-', '')}`],
            sources: [
              {
                title: target.dataset ? target.dataset.name : target.query,
                url: target.url,
                source: target.dataset ? target.dataset.source : 'Open Web',
              },
            ],
            confidence: 0.88,
            verified: false,
            license: target.dataset?.license || 'Open Access',
            dateCollected: new Date().toISOString().slice(0, 10),
            contentHash,
            learnedAt: Date.now(),
            origin: target.origin,
          };
        } else {
          throw err;
        }
      }

      if (target.dataset) {
        this.state.discoveredDatasets = this.state.discoveredDatasets.map((d) =>
          d.id === target.dataset?.id ? {...d, learned: true} : d
        );
      }

      if (!note) {
        this.state.lastRunAt = Date.now();
        saveState(this.state);
        return {started: true, reason: 'Skipped duplicate or empty result.'};
      }

      this.enqueueFollowUps(note.topic, `${note.summary} ${note.keyPoints.join(' ')}`);

      this.state.notes = [note, ...this.state.notes].slice(0, MAX_STORED_NOTES);
      this.state.totalLearned += 1;
      this.state.lastRunAt = note.learnedAt;
      saveState(this.state);
      return {started: true, note};
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Background web discovery failed.';
      this.lastError = msg;
      this.state.lastRunAt = Date.now();
      saveState(this.state);
      if (/429|rate limit|quota|resource_exhausted/i.test(msg)) {
        this.scheduleNext(Math.max(this.state.intervalMinutes, 20) * 60 * 1000);
      }
      return {started: false, reason: msg};
    } finally {
      this.running = false;
      this.currentTopic = null;
    }
  }
}
