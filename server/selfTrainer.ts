import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type {AutoLearnedNote} from './autonomousLearner';

export interface SelfEvalRecord {
  id: string;
  noteId: string;
  topic: string;
  category: string;
  question: string;
  modelAnswer: string;
  score: number; // 0-100
  passed: boolean;
  lesson: string;
  evaluatedAt: number;
  usedFallback: boolean;
}

export interface SelfLesson {
  id: string;
  topic: string;
  category: string;
  lesson: string;
  score: number;
  createdAt: number;
}

export interface AutoDatasetPair {
  instruction: string;
  input: string;
  output: string;
  topic: string;
  category: string;
  score: number;
  source: string;
  createdAt: string;
}

export interface SelfTrainConfig {
  enabled: boolean;
  intervalMinutes: number;
}

export interface SelfTrainStatus {
  enabled: boolean;
  running: boolean;
  intervalMinutes: number;
  currentTopic: string | null;
  lastRunAt: number | null;
  nextRunAt: number | null;
  lastError: string | null;
  totalCycles: number;
  totalPassed: number;
  averageScore: number | null;
  datasetPairsCount: number;
  activeLessons: SelfLesson[];
  recentEvals: SelfEvalRecord[];
}

interface PersistedSelfTrainState {
  enabled: boolean;
  intervalMinutes: number;
  totalCycles: number;
  totalPassed: number;
  scoreSum: number;
  lastRunAt: number | null;
  evaluatedNoteIds: string[];
  activeLessons: SelfLesson[];
  recentEvals: SelfEvalRecord[];
  datasetPairs: AutoDatasetPair[];
}

export interface SelfEvalGeneration {
  question: string;
  modelAnswer: string;
  score: number;
  lesson: string;
  referenceOutput: string;
  usedFallback: boolean;
}

export interface SelfTrainerDependencies {
  getAvailableNotes: () => AutoLearnedNote[];
  learnFreshNoteIfEmpty: () => Promise<AutoLearnedNote | undefined>;
  evaluateNoteWithModel: (note: AutoLearnedNote) => Promise<SelfEvalGeneration>;
}

const DATA_DIR = path.resolve(process.cwd(), '.aria-data');
const STATE_FILE = path.join(DATA_DIR, 'self-training.json');
const DATASET_FILE = path.join(DATA_DIR, 'auto-training-dataset.jsonl');
const MIN_INTERVAL_MIN = 15;
const MAX_INTERVAL_MIN = 120;
const PASS_SCORE = 70;
const MAX_EVALS = 40;
const MAX_LESSONS = 25;
const MAX_DATASET_PAIRS = 500;

function clampInterval(minutes: unknown): number {
  const num = Number(minutes);
  if (!Number.isFinite(num)) return 30;
  return Math.max(MIN_INTERVAL_MIN, Math.min(MAX_INTERVAL_MIN, Math.round(num)));
}

function loadState(): PersistedSelfTrainState {
  const fallback: PersistedSelfTrainState = {
    enabled: true,
    intervalMinutes: 30,
    totalCycles: 0,
    totalPassed: 0,
    scoreSum: 0,
    lastRunAt: null,
    evaluatedNoteIds: [],
    activeLessons: [],
    recentEvals: [],
    datasetPairs: [],
  };
  try {
    if (!fs.existsSync(STATE_FILE)) return fallback;
    const raw = fs.readFileSync(STATE_FILE, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<PersistedSelfTrainState>;
    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : true,
      intervalMinutes: clampInterval(parsed.intervalMinutes ?? 30),
      totalCycles: Number.isFinite(parsed.totalCycles) ? Number(parsed.totalCycles) : 0,
      totalPassed: Number.isFinite(parsed.totalPassed) ? Number(parsed.totalPassed) : 0,
      scoreSum: Number.isFinite(parsed.scoreSum) ? Number(parsed.scoreSum) : 0,
      lastRunAt: typeof parsed.lastRunAt === 'number' ? parsed.lastRunAt : null,
      evaluatedNoteIds: Array.isArray(parsed.evaluatedNoteIds) ? parsed.evaluatedNoteIds.slice(0, 500) : [],
      activeLessons: Array.isArray(parsed.activeLessons) ? parsed.activeLessons.slice(0, MAX_LESSONS) : [],
      recentEvals: Array.isArray(parsed.recentEvals) ? parsed.recentEvals.slice(0, MAX_EVALS) : [],
      datasetPairs: Array.isArray(parsed.datasetPairs) ? parsed.datasetPairs.slice(0, MAX_DATASET_PAIRS) : [],
    };
  } catch {
    return fallback;
  }
}

function saveState(state: PersistedSelfTrainState): void {
  try {
    fs.mkdirSync(DATA_DIR, {recursive: true});
    const tmp = `${STATE_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf-8');
    fs.renameSync(tmp, STATE_FILE);

    const jsonl = state.datasetPairs
      .map((pair) => JSON.stringify(pair))
      .join('\n');
    const dsTmp = `${DATASET_FILE}.tmp`;
    fs.writeFileSync(dsTmp, jsonl ? `${jsonl}\n` : '', 'utf-8');
    fs.renameSync(dsTmp, DATASET_FILE);
  } catch {
    // Non-fatal on restricted filesystems
  }
}

export class AutonomousSelfTrainer {
  private state: PersistedSelfTrainState;
  private deps: SelfTrainerDependencies;
  private running = false;
  private currentTopic: string | null = null;
  private lastError: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private nextRunAt: number | null = null;

  constructor(deps: SelfTrainerDependencies) {
    this.deps = deps;
    this.state = loadState();
  }

  public start(): void {
    this.scheduleNext(45_000); // Gentle initial delay after server boot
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
      void this.runCycle(false).finally(() => {
        this.scheduleNext();
      });
    }, delayMs);
    if (typeof this.timer.unref === 'function') {
      this.timer.unref();
    }
  }

  public updateConfig(patch: Partial<SelfTrainConfig>): SelfTrainStatus {
    if (typeof patch.enabled === 'boolean') {
      this.state.enabled = patch.enabled;
    }
    if (patch.intervalMinutes !== undefined) {
      this.state.intervalMinutes = clampInterval(patch.intervalMinutes);
    }
    saveState(this.state);
    this.scheduleNext(this.state.enabled ? this.state.intervalMinutes * 60 * 1000 : undefined);
    return this.getStatus();
  }

  public getStatus(): SelfTrainStatus {
    const avg =
      this.state.totalCycles > 0
        ? Math.round(this.state.scoreSum / this.state.totalCycles)
        : null;
    return {
      enabled: this.state.enabled,
      running: this.running,
      intervalMinutes: this.state.intervalMinutes,
      currentTopic: this.currentTopic,
      lastRunAt: this.state.lastRunAt,
      nextRunAt: this.nextRunAt,
      lastError: this.lastError,
      totalCycles: this.state.totalCycles,
      totalPassed: this.state.totalPassed,
      averageScore: avg,
      datasetPairsCount: this.state.datasetPairs.length,
      activeLessons: this.state.activeLessons.slice(0, MAX_LESSONS),
      recentEvals: this.state.recentEvals.slice(0, 12),
    };
  }

  public getLessonsForPrompt(limit = 8): string[] {
    return this.state.activeLessons
      .slice(0, limit)
      .map((item) => `[${item.topic}] ${item.lesson}`);
  }

  public getDatasetJsonl(): string {
    if (this.state.datasetPairs.length === 0) return '';
    return `${this.state.datasetPairs.map((pair) => JSON.stringify(pair)).join('\n')}\n`;
  }

  public deleteLesson(id: string): boolean {
    const before = this.state.activeLessons.length;
    this.state.activeLessons = this.state.activeLessons.filter((l) => l.id !== id);
    if (this.state.activeLessons.length !== before) {
      saveState(this.state);
      return true;
    }
    return false;
  }

  public clearAll(): void {
    this.state.totalCycles = 0;
    this.state.totalPassed = 0;
    this.state.scoreSum = 0;
    this.state.lastRunAt = null;
    this.state.evaluatedNoteIds = [];
    this.state.activeLessons = [];
    this.state.recentEvals = [];
    this.state.datasetPairs = [];
    this.lastError = null;
    saveState(this.state);
  }

  private async pickNextNote(): Promise<AutoLearnedNote | undefined> {
    const notes = this.deps.getAvailableNotes();
    const seen = new Set(this.state.evaluatedNoteIds);

    // 1. Prefer newly learned notes that haven't been self-evaluated yet
    const unseen = notes.find((n) => !seen.has(n.id));
    if (unseen) return unseen;

    // 2. If caught up, try harvesting one fresh web note first
    try {
      const fresh = await this.deps.learnFreshNoteIfEmpty();
      if (fresh && !seen.has(fresh.id)) return fresh;
    } catch {
      // Fall back to re-testing weakest existing topic
    }

    // 3. Re-evaluate the lowest-scoring topic to reinforce weak spots
    if (this.state.recentEvals.length > 0 && notes.length > 0) {
      const weakest = [...this.state.recentEvals].sort((a, b) => a.score - b.score)[0];
      const match = notes.find((n) => n.id === weakest.noteId);
      if (match) return match;
    }

    return notes[0];
  }

  public async runCycle(force = false): Promise<{
    started: boolean;
    evalRecord?: SelfEvalRecord;
    reason?: string;
  }> {
    if (this.running) {
      return {started: false, reason: 'A self-training cycle is already running.'};
    }
    if (!force && !this.state.enabled) {
      return {started: false, reason: 'Autonomous self-training is paused.'};
    }

    this.running = true;
    this.lastError = null;

    try {
      const note = await this.pickNextNote();
      if (!note) {
        this.lastError = 'No learned topics available yet. Run web learning first.';
        return {started: false, reason: this.lastError};
      }

      this.currentTopic = note.topic;
      const result = await this.deps.evaluateNoteWithModel(note);
      const safeScore = Math.max(0, Math.min(100, Math.round(result.score)));
      const passed = safeScore >= PASS_SCORE;

      const evalRecord: SelfEvalRecord = {
        id: `eval-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        noteId: note.id,
        topic: note.topic,
        category: note.category,
        question: result.question.trim().slice(0, 260),
        modelAnswer: result.modelAnswer.trim().slice(0, 600),
        score: safeScore,
        passed,
        lesson: result.lesson.trim().slice(0, 320),
        evaluatedAt: Date.now(),
        usedFallback: result.usedFallback,
      };

      this.state.totalCycles += 1;
      if (passed) this.state.totalPassed += 1;
      this.state.scoreSum += safeScore;
      this.state.lastRunAt = evalRecord.evaluatedAt;

      if (!this.state.evaluatedNoteIds.includes(note.id)) {
        this.state.evaluatedNoteIds.unshift(note.id);
        this.state.evaluatedNoteIds = this.state.evaluatedNoteIds.slice(0, 500);
      }

      this.state.recentEvals = [evalRecord, ...this.state.recentEvals].slice(0, MAX_EVALS);

      // Distill refined lesson into persistent prompt memory (dedupe by topic)
      if (evalRecord.lesson) {
        const filtered = this.state.activeLessons.filter(
          (l) => l.topic.toLowerCase() !== note.topic.toLowerCase()
        );
        this.state.activeLessons = [
          {
            id: `lesson-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
            topic: note.topic,
            category: note.category,
            lesson: evalRecord.lesson,
            score: safeScore,
            createdAt: evalRecord.evaluatedAt,
          },
          ...filtered,
        ].slice(0, MAX_LESSONS);
      }

      // Auto-curate verified instruction-output pair into JSONL fine-tuning dataset
      if (passed && result.referenceOutput.trim()) {
        const instructionKey = evalRecord.question.toLowerCase().trim();
        const exists = this.state.datasetPairs.some(
          (pair) => pair.instruction.toLowerCase().trim() === instructionKey
        );
        if (!exists) {
          this.state.datasetPairs = [
            {
              instruction: evalRecord.question,
              input: '',
              output: result.referenceOutput.trim().slice(0, 1500),
              topic: note.topic,
              category: note.category,
              score: safeScore,
              source: note.sources[0]?.source || 'Autonomous Web Learner',
              createdAt: new Date(evalRecord.evaluatedAt).toISOString(),
            },
            ...this.state.datasetPairs,
          ].slice(0, MAX_DATASET_PAIRS);
        }
      }

      saveState(this.state);
      return {started: true, evalRecord};
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Self-training cycle failed.';
      this.lastError = msg;
      this.state.lastRunAt = Date.now();
      saveState(this.state);
      if (/429|rate limit|quota|resource_exhausted/i.test(msg)) {
        this.scheduleNext(Math.max(this.state.intervalMinutes, 30) * 60 * 1000);
      }
      return {started: false, reason: msg};
    } finally {
      this.running = false;
      this.currentTopic = null;
    }
  }
}
