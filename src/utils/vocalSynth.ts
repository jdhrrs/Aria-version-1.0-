import type {GeneratedMusicTrack, VocalStyleMode} from '../types';
import {noteToFrequency} from './musicEngine';

/**
 * Finds the active target melody/chord frequency at a given song time in seconds.
 */
function getActiveTargetNotes(
  song: GeneratedMusicTrack,
  songTimeSec: number,
  bpm: number,
  introSec: number
): {lead: number; harmonyLow: number; harmonyHigh: number; chordFreqs: number[]} {
  const stepSec = 60 / Math.max(60, Math.min(170, bpm)) / 2;
  const localTime = Math.max(0, songTimeSec - introSec);
  const totalSteps = 32;
  const stepFloat = (localTime / stepSec) % totalSteps;

  // Find active chord
  let chord = song.chords[0];
  for (const c of song.chords) {
    if (stepFloat >= c.step && stepFloat < c.step + c.duration) {
      chord = c;
      break;
    }
  }
  const chordFreqs = (chord?.notes?.length ? chord.notes : ['C3', 'Eb3', 'G3', 'Bb3']).map((n) => {
    const f = noteToFrequency(n);
    // Keep carrier frequencies in a warm vocal-friendly register (120–520 Hz)
    let out = f;
    while (out < 130) out *= 2;
    while (out > 480) out /= 2;
    return out;
  });

  // Find active melody note or fall back to chord top note
  let lead = chordFreqs[chordFreqs.length - 1] || 261.63;
  for (const m of song.melody) {
    if (stepFloat >= m.step && stepFloat < m.step + m.duration) {
      let mf = noteToFrequency(m.note);
      while (mf < 165) mf *= 2;
      while (mf > 560) mf /= 2;
      lead = mf;
      break;
    }
  }

  const harmonyLow = chordFreqs[0] || lead * 0.7937; // ~major/minor 3rd or root below
  const harmonyHigh = Math.min(680, (chordFreqs[1] || lead) * 1.498); // ~5th above

  return {lead, harmonyLow, harmonyHigh, chordFreqs};
}

/**
 * Lightweight zero-dependency autocorrelation pitch estimator for voiced frames.
 */
function estimateFramePitch(
  input: Float32Array,
  start: number,
  windowLen: number,
  sampleRate: number
): number {
  const minLag = Math.floor(sampleRate / 420); // max 420 Hz
  const maxLag = Math.min(Math.floor(sampleRate / 75), Math.floor(windowLen * 0.5)); // min 75 Hz
  let energy = 0;
  for (let i = 0; i < windowLen; i += 2) {
    const s = input[start + i] || 0;
    energy += s * s;
  }
  const rms = Math.sqrt(energy / (windowLen / 2));
  if (rms < 0.015) return 0; // unvoiced / silence

  let bestLag = 0;
  let bestCorr = 0;
  for (let lag = minLag; lag <= maxLag; lag += 2) {
    let corr = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < windowLen - lag; i += 4) {
      const a = input[start + i] || 0;
      const b = input[start + i + lag] || 0;
      corr += a * b;
      normA += a * a;
      normB += b * b;
    }
    const denom = Math.sqrt(normA * normB) || 1;
    const score = corr / denom;
    if (score > bestCorr) {
      bestCorr = score;
      bestLag = lag;
    }
  }

  if (bestCorr < 0.38 || bestLag <= 0) return 0;
  return sampleRate / bestLag;
}

/**
 * Time-preserving Hann-windowed overlap-add pitch shifter locked to target song notes.
 */
function pitchShiftTrackToTarget(
  input: Float32Array,
  sampleRate: number,
  song: GeneratedMusicTrack,
  bpm: number,
  introSec: number,
  mode: 'lead' | 'low' | 'high'
): Float32Array {
  const length = input.length;
  const output = new Float32Array(length);
  const grainSize = Math.floor(sampleRate * 0.044); // 44ms vocal grain
  const hop = Math.floor(grainSize / 2); // 50% overlap Hann -> unity gain

  const hann = new Float32Array(grainSize);
  for (let i = 0; i < grainSize; i += 1) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (grainSize - 1)));
  }

  let smoothedRatio = 1.0;
  for (let pos = 0; pos + grainSize < length; pos += hop) {
    const timeSec = introSec + pos / sampleRate;
    const targets = getActiveTargetNotes(song, timeSec, bpm, introSec);
    const targetFreq =
      mode === 'low' ? targets.harmonyLow : mode === 'high' ? targets.harmonyHigh : targets.lead;

    const detected = estimateFramePitch(input, pos, grainSize, sampleRate);
    let desiredRatio = 1.0;

    if (detected > 0) {
      // Shift to nearest octave matching target note to keep voice natural
      let shiftedTarget = targetFreq;
      while (shiftedTarget / detected > 1.5) shiftedTarget /= 2;
      while (shiftedTarget / detected < 0.66) shiftedTarget *= 2;
      desiredRatio = Math.max(0.62, Math.min(1.62, shiftedTarget / detected));
    } else if (mode === 'low') {
      desiredRatio = 0.84;
    } else if (mode === 'high') {
      desiredRatio = 1.26;
    }

    // Subtle singing vibrato (5.5 Hz)
    const vibrato = 1 + Math.sin(2 * Math.PI * 5.5 * (pos / sampleRate)) * 0.008;
    // Smooth portamento glide between pitches
    smoothedRatio = smoothedRatio * 0.72 + desiredRatio * 0.28;
    const ratio = smoothedRatio * vibrato;

    // Resample grain around center without changing overall song duration
    const half = grainSize * 0.5;
    for (let i = 0; i < grainSize; i += 1) {
      const readOffset = (i - half) * ratio + half;
      const readIdx = pos + readOffset;
      const idx0 = Math.max(0, Math.min(length - 2, Math.floor(readIdx)));
      const frac = Math.max(0, Math.min(1, readIdx - idx0));
      const sample = input[idx0] * (1 - frac) + input[idx0 + 1] * frac;
      output[pos + i] += sample * hann[i];
    }
  }

  return output;
}

/**
 * Simple 2-pole RBJ biquad bandpass filter processor for the 18-band channel vocoder.
 */
function runBandpass(input: Float32Array, sampleRate: number, freq: number, q: number): Float32Array {
  const omega = (2 * Math.PI * Math.min(freq, sampleRate * 0.44)) / sampleRate;
  const sinW = Math.sin(omega);
  const cosW = Math.cos(omega);
  const alpha = sinW / (2 * q);

  const b0 = alpha;
  const b2 = -alpha;
  const a0 = 1 + alpha;
  const a1 = -2 * cosW;
  const a2 = 1 - alpha;

  const nb0 = b0 / a0;
  const nb2 = b2 / a0;
  const na1 = a1 / a0;
  const na2 = a2 / a0;

  const out = new Float32Array(input.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;

  for (let i = 0; i < input.length; i += 1) {
    const x0 = input[i];
    const y0 = nb0 * x0 + nb2 * x2 - na1 * y1 - na2 * y2;
    out[i] = y0;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
  }
  return out;
}

/**
 * Renders a genuine 18-band chord-locked Channel Vocoder (Daft Punk / Imogen Heap style).
 */
function renderChannelVocoder(
  input: Float32Array,
  sampleRate: number,
  song: GeneratedMusicTrack,
  bpm: number,
  introSec: number
): Float32Array {
  const length = input.length;

  // Build lush chord carrier wave following song.chords live across the entire vocal duration
  const carrier = new Float32Array(length);
  const phases = [0, 0, 0, 0, 0, 0];
  for (let i = 0; i < length; i += 1) {
    const t = introSec + i / sampleRate;
    const {chordFreqs} = getActiveTargetNotes(song, t, bpm, introSec);
    let sample = 0;
    const count = Math.min(4, chordFreqs.length);
    for (let c = 0; c < count; c += 1) {
      const f = chordFreqs[c];
      // Rich harmonically bright sawtooth carrier for crisp vocoder formants
      phases[c] = (phases[c] + f / sampleRate) % 1;
      const saw = phases[c] * 2 - 1;
      // Add subtle sub-octave warmth
      const sub = Math.sin(2 * Math.PI * phases[c]) * 0.35;
      sample += (saw + sub) / count;
    }
    // High-frequency breath/sibilance excitation so consonants stay intelligible
    const sibilance = (Math.random() * 2 - 1) * 0.14;
    carrier[i] = sample * 0.9 + sibilance;
  }

  const numBands = 18;
  const minFreq = 160;
  const maxFreq = 6800;
  const out = new Float32Array(length);
  const envAttack = Math.exp(-1 / (sampleRate * 0.004));
  const envRelease = Math.exp(-1 / (sampleRate * 0.022));

  for (let b = 0; b < numBands; b += 1) {
    const ratio = b / (numBands - 1);
    const freq = minFreq * Math.pow(maxFreq / minFreq, ratio);
    const q = 3.8 + ratio * 2.2;

    const modBand = runBandpass(input, sampleRate, freq, q);
    const carBand = runBandpass(carrier, sampleRate, freq, q);

    let env = 0;
    const gainBoost = 1.65 + ratio * 1.1; // Slight upper-mid lift for crystal clear lyrics
    for (let i = 0; i < length; i += 1) {
      const rect = Math.abs(modBand[i]);
      env = rect > env ? envAttack * env + (1 - envAttack) * rect : envRelease * env + (1 - envRelease) * rect;
      out[i] += carBand[i] * env * gainBoost;
    }
  }

  // Normalize smoothly with gentle soft clip
  let peak = 0;
  for (let i = 0; i < length; i += 1) {
    const a = Math.abs(out[i]);
    if (a > peak) peak = a;
  }
  const scale = peak > 0.01 ? 0.9 / peak : 1;
  for (let i = 0; i < length; i += 1) {
    out[i] = Math.tanh(out[i] * scale * 1.25);
  }
  return out;
}

/**
 * Produces a stereo processed vocal AudioBuffer matching the chosen singing mode.
 */
export async function processVocalForMode(
  rawBuffer: AudioBuffer,
  song: GeneratedMusicTrack,
  bpm: number,
  mode: VocalStyleMode
): Promise<AudioBuffer> {
  if (mode === 'natural') {
    return rawBuffer;
  }

  const sampleRate = rawBuffer.sampleRate;
  const length = rawBuffer.length;
  const mono = rawBuffer.getChannelData(0);
  const introSec = Math.min(1.6, (60 / Math.max(60, bpm)) * 2);

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as {webkitAudioContext: typeof AudioContext}).webkitAudioContext;
  const tempCtx = new AudioCtx();
  const outBuf = tempCtx.createBuffer(2, length, sampleRate);
  void tempCtx.close().catch(() => undefined);

  const left = outBuf.getChannelData(0);
  const right = outBuf.getChannelData(1);

  if (mode === 'autotune') {
    const tuned = pitchShiftTrackToTarget(mono, sampleRate, song, bpm, introSec, 'lead');
    for (let i = 0; i < length; i += 1) {
      // Blend 78% melody-tuned singing + 22% crisp dry voice for crystal clear diction
      const mix = tuned[i] * 0.78 + mono[i] * 0.22;
      left[i] = Math.max(-0.98, Math.min(0.98, mix));
      right[i] = Math.max(-0.98, Math.min(0.98, mix));
    }
    return outBuf;
  }

  if (mode === 'harmony') {
    const lead = pitchShiftTrackToTarget(mono, sampleRate, song, bpm, introSec, 'lead');
    const low = pitchShiftTrackToTarget(mono, sampleRate, song, bpm, introSec, 'low');
    const high = pitchShiftTrackToTarget(mono, sampleRate, song, bpm, introSec, 'high');
    // Subtle stereo Haas offset for wide lush radio choir feel
    const haasShift = Math.floor(sampleRate * 0.014);
    for (let i = 0; i < length; i += 1) {
      const dry = mono[i] * 0.18;
      const l = lead[i] * 0.62 + low[Math.max(0, i - haasShift)] * 0.44 + high[i] * 0.14 + dry;
      const r = lead[i] * 0.62 + high[Math.max(0, i - haasShift)] * 0.4 + low[i] * 0.14 + dry;
      left[i] = Math.tanh(l * 0.95);
      right[i] = Math.tanh(r * 0.95);
    }
    return outBuf;
  }

  // 'vocoder' mode: lush 18-band chord-locked vocoder with crisp dry lyric blend
  const vocoded = renderChannelVocoder(mono, sampleRate, song, bpm, introSec);
  for (let i = 0; i < length; i += 1) {
    const blend = vocoded[i] * 0.8 + mono[i] * 0.2;
    left[i] = Math.max(-0.98, Math.min(0.98, blend));
    right[i] = Math.max(-0.98, Math.min(0.98, blend));
  }
  return outBuf;
}
