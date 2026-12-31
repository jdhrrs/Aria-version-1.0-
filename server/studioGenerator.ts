export interface GeneratedArtworkResult {
  title: string;
  description: string;
  style: string;
  aspectRatio: '1:1' | '4:3' | '3:4';
  palette: string[];
  svg: string;
}

export type MusicSynthPreset =
  | 'lofi'
  | 'synthwave'
  | 'ambient'
  | 'acoustic'
  | 'hiphop'
  | 'chiptune'
  | 'piano'
  | 'funk';

export interface MusicNoteEvent {
  step: number; // 0-31
  note: string; // e.g. "C4", "Eb3"
  duration: number; // in steps (1-8)
  velocity?: number; // 0.1-1.0
}

export interface GeneratedMusicResult {
  title: string;
  genre: string;
  mood: string;
  musicalKey: string;
  bpm: number;
  synth: MusicSynthPreset;
  lyrics: string;
  chords: Array<{step: number; duration: number; notes: string[]; label?: string}>;
  bass: MusicNoteEvent[];
  melody: MusicNoteEvent[];
  drums: {
    kick: number[];
    snare: number[];
    hihat: number[];
    clap: number[];
  };
}

export function getSvgDimensions(aspectRatio: string): {
  ratio: '1:1' | '4:3' | '3:4';
  width: number;
  height: number;
} {
  if (aspectRatio === '4:3') return {ratio: '4:3', width: 800, height: 600};
  if (aspectRatio === '3:4') return {ratio: '3:4', width: 600, height: 800};
  return {ratio: '1:1', width: 720, height: 720};
}

/**
 * Strictly sanitizes AI-generated SVG markup so it is safe to render inline or export.
 */
export function sanitizeSvgMarkup(raw: string, width: number, height: number): string {
  const match = raw.match(/<svg\b[\s\S]*?<\/svg>/i);
  if (!match) return '';

  let svg = match[0]
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject\b[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/<(iframe|object|embed|applet|meta|link|audio|video)\b[\s\S]*?(?:<\/\1>|\/?>)/gi, '')
    .replace(/<style\b[\s\S]*?<\/style>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s(?:xlink:)?href\s*=\s*(?:"(?!#)[^"]*"|'(?!#)[^']*')/gi, '')
    .replace(/url\(\s*['"]?\s*(?!#)[^)]+\)/gi, 'none');

  // Ensure proper viewBox and xmlns for reliable canvas PNG export
  if (!/\bxmlns\s*=/i.test(svg)) {
    svg = svg.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  if (!/\bviewBox\s*=/i.test(svg)) {
    svg = svg.replace(/<svg\b/i, `<svg viewBox="0 0 ${width} ${height}"`);
  }

  return svg.slice(0, 60_000).trim();
}

export function extractHexPalette(svg: string, explicit?: unknown): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const addHex = (val: string) => {
    const clean = val.trim().toUpperCase();
    if (/^#[0-9A-F]{6}$/.test(clean) && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  };

  if (Array.isArray(explicit)) {
    for (const item of explicit) {
      if (typeof item === 'string') addHex(item);
    }
  }
  const matches = svg.match(/#[0-9a-fA-F]{6}\b/g) ?? [];
  for (const hex of matches) {
    addHex(hex);
    if (out.length >= 6) break;
  }
  return out.slice(0, 6);
}

const VALID_SYNTHS: MusicSynthPreset[] = [
  'lofi',
  'synthwave',
  'ambient',
  'acoustic',
  'hiphop',
  'chiptune',
  'piano',
  'funk',
];

const NOTE_RE = /^[A-G](?:#|b)?[1-7]$/;

function normalizeNote(raw: unknown, fallback = 'C4'): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw
    .trim()
    .replace(/^([a-g])/, (m) => m.toUpperCase());
  return NOTE_RE.test(cleaned) ? cleaned : fallback;
}

function clampStepList(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const set = new Set<number>();
  for (const item of raw) {
    const n = Math.round(Number(item));
    if (Number.isFinite(n) && n >= 0 && n <= 31) {
      set.add(n);
    }
  }
  return Array.from(set).sort((a, b) => a - b);
}

function pickSynthPreset(raw: unknown, styleHint: string): MusicSynthPreset {
  const candidate = String(raw || '').toLowerCase().trim();
  if (VALID_SYNTHS.includes(candidate as MusicSynthPreset)) {
    return candidate as MusicSynthPreset;
  }
  const hint = styleHint.toLowerCase();
  if (/synth|retro|80s|neon/.test(hint)) return 'synthwave';
  if (/ambient|space|dream|chill pad|meditat/.test(hint)) return 'ambient';
  if (/acoustic|indie|folk|guitar/.test(hint)) return 'acoustic';
  if (/hip[\s-]?hop|trap|boom|rap/.test(hint)) return 'hiphop';
  if (/chip|8[\s-]?bit|retro game|pixel/.test(hint)) return 'chiptune';
  if (/piano|ballad|classical/.test(hint)) return 'piano';
  if (/funk|groove|disco/.test(hint)) return 'funk';
  return 'lofi';
}

export function buildFallbackComposition(prompt: string, styleHint: string): GeneratedMusicResult {
  const synth = pickSynthPreset('', `${styleHint} ${prompt}`);
  const bpmMap: Record<MusicSynthPreset, number> = {
    lofi: 82,
    synthwave: 112,
    ambient: 72,
    acoustic: 96,
    hiphop: 92,
    chiptune: 128,
    piano: 78,
    funk: 110,
  };
  return {
    title: prompt.trim().slice(0, 48) || 'Midnight Sketch',
    genre: styleHint || 'Lo-Fi Chill',
    mood: 'Warm & Atmospheric',
    musicalKey: 'C minor',
    bpm: bpmMap[synth],
    synth,
    lyrics: '',
    chords: [
      {step: 0, duration: 8, notes: ['C3', 'Eb3', 'G3', 'Bb3'], label: 'Cm7'},
      {step: 8, duration: 8, notes: ['Ab2', 'C3', 'Eb3', 'G3'], label: 'Abmaj7'},
      {step: 16, duration: 8, notes: ['Eb3', 'G3', 'Bb3', 'D4'], label: 'Ebmaj7'},
      {step: 24, duration: 8, notes: ['Bb2', 'D3', 'F3', 'Ab3'], label: 'Bb7'},
    ],
    bass: [
      {step: 0, note: 'C2', duration: 6, velocity: 0.9},
      {step: 6, note: 'G2', duration: 2, velocity: 0.7},
      {step: 8, note: 'Ab2', duration: 6, velocity: 0.9},
      {step: 14, note: 'Eb2', duration: 2, velocity: 0.7},
      {step: 16, note: 'Eb2', duration: 6, velocity: 0.9},
      {step: 22, note: 'Bb2', duration: 2, velocity: 0.7},
      {step: 24, note: 'Bb1', duration: 6, velocity: 0.9},
      {step: 30, note: 'D2', duration: 2, velocity: 0.75},
    ],
    melody: [
      {step: 0, note: 'G4', duration: 3, velocity: 0.85},
      {step: 4, note: 'Bb4', duration: 2, velocity: 0.8},
      {step: 6, note: 'C5', duration: 2, velocity: 0.9},
      {step: 10, note: 'Eb5', duration: 3, velocity: 0.85},
      {step: 14, note: 'D5', duration: 2, velocity: 0.75},
      {step: 16, note: 'Bb4', duration: 4, velocity: 0.85},
      {step: 20, note: 'G4', duration: 2, velocity: 0.8},
      {step: 22, note: 'F4', duration: 2, velocity: 0.75},
      {step: 24, note: 'G4', duration: 4, velocity: 0.85},
      {step: 28, note: 'Eb4', duration: 4, velocity: 0.8},
    ],
    drums: {
      kick: synth === 'ambient' ? [0, 16] : [0, 6, 8, 16, 22, 24],
      snare: synth === 'ambient' ? [] : [4, 12, 20, 28],
      hihat:
        synth === 'ambient'
          ? [0, 8, 16, 24]
          : [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30],
      clap: synth === 'hiphop' || synth === 'funk' ? [4, 12, 20, 28] : [12, 28],
    },
  };
}

export function normalizeMusicComposition(
  raw: Record<string, unknown>,
  prompt: string,
  styleHint: string
): GeneratedMusicResult {
  const fallback = buildFallbackComposition(prompt, styleHint);
  const rawBpm = Number(raw.bpm);
  const bpm = Number.isFinite(rawBpm) ? Math.max(60, Math.min(170, Math.round(rawBpm))) : fallback.bpm;

  const chords = Array.isArray(raw.chords)
    ? raw.chords
        .map((c) => {
          if (!c || typeof c !== 'object') return null;
          const obj = c as {step?: unknown; duration?: unknown; notes?: unknown; label?: unknown};
          const step = Math.max(0, Math.min(31, Math.round(Number(obj.step) || 0)));
          const duration = Math.max(2, Math.min(16, Math.round(Number(obj.duration) || 8)));
          const notes = Array.isArray(obj.notes)
            ? obj.notes.map((n) => normalizeNote(n, 'C3')).slice(0, 5)
            : [];
          if (notes.length === 0) return null;
          return {
            step,
            duration,
            notes,
            label: typeof obj.label === 'string' ? obj.label.trim().slice(0, 18) : undefined,
          };
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x))
        .slice(0, 8)
    : [];

  const parseNotes = (list: unknown, defNote: string): MusicNoteEvent[] => {
    if (!Array.isArray(list)) return [];
    const out: MusicNoteEvent[] = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as {step?: unknown; note?: unknown; duration?: unknown; velocity?: unknown};
      const step = Math.max(0, Math.min(31, Math.round(Number(obj.step) || 0)));
      const duration = Math.max(1, Math.min(8, Math.round(Number(obj.duration) || 2)));
      const velNum = Number(obj.velocity);
      const velocity = Number.isFinite(velNum) ? Math.max(0.2, Math.min(1, velNum)) : 0.8;
      out.push({step, note: normalizeNote(obj.note, defNote), duration, velocity});
      if (out.length >= 48) break;
    }
    return out;
  };

  const bass = parseNotes(raw.bass, 'C2');
  const melody = parseNotes(raw.melody, 'G4');

  const rawDrums =
    raw.drums && typeof raw.drums === 'object' ? (raw.drums as Record<string, unknown>) : {};
  const kick = clampStepList(rawDrums.kick);
  const snare = clampStepList(rawDrums.snare);
  const hihat = clampStepList(rawDrums.hihat);
  const clap = clampStepList(rawDrums.clap);

  const hasAnyDrums = kick.length + snare.length + hihat.length + clap.length > 0;

  const rawLyrics = raw.lyrics;
  const lyrics = Array.isArray(rawLyrics)
    ? rawLyrics
        .filter((line): line is string => typeof line === 'string' && line.trim().length > 0)
        .map((line) => line.trim())
        .join('\n')
        .slice(0, 20000)
    : typeof rawLyrics === 'string'
      ? rawLyrics.trim().slice(0, 20000)
      : '';

  return {
    title:
      typeof raw.title === 'string' && raw.title.trim()
        ? raw.title.trim().slice(0, 64)
        : fallback.title,
    genre:
      typeof raw.genre === 'string' && raw.genre.trim()
        ? raw.genre.trim().slice(0, 40)
        : fallback.genre,
    mood:
      typeof raw.mood === 'string' && raw.mood.trim()
        ? raw.mood.trim().slice(0, 48)
        : fallback.mood,
    musicalKey:
      typeof raw.musicalKey === 'string' && raw.musicalKey.trim()
        ? raw.musicalKey.trim().slice(0, 24)
        : fallback.musicalKey,
    bpm,
    synth: pickSynthPreset(raw.synth, `${styleHint} ${String(raw.genre || '')}`),
    lyrics,
    chords: chords.length > 0 ? chords : fallback.chords,
    bass: bass.length > 0 ? bass : fallback.bass,
    melody: melody.length > 0 ? melody : fallback.melody,
    drums: hasAnyDrums ? {kick, snare, hihat, clap} : fallback.drums,
  };
}
