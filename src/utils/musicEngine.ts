import type {GeneratedMusicTrack, MusicSynthPreset} from '../types';

export type TrackMuteState = {
  vocals: boolean;
  drums: boolean;
  bass: boolean;
  chords: boolean;
  melody: boolean;
};

const NOTE_SEMITONES: Record<string, number> = {
  C: 0,
  'C#': 1,
  Db: 1,
  D: 2,
  'D#': 3,
  Eb: 3,
  E: 4,
  F: 5,
  'F#': 6,
  Gb: 6,
  G: 7,
  'G#': 8,
  Ab: 8,
  A: 9,
  'A#': 10,
  Bb: 10,
  B: 11,
};

export function noteToFrequency(note: string): number {
  const m = note.trim().match(/^([A-G](?:#|b)?)(\d)$/);
  if (!m) return 261.63;
  const semi = NOTE_SEMITONES[m[1]] ?? 0;
  const octave = Number(m[2]);
  const midi = (octave + 1) * 12 + semi;
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function createNoiseBuffer(ctx: BaseAudioContext, seconds = 0.5): AudioBuffer {
  const length = Math.max(1, Math.floor(ctx.sampleRate * seconds));
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch += 1) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < length; i += 1) {
      data[i] = Math.random() * 2 - 1;
    }
  }
  return buffer;
}

/**
 * Generates a smooth stereo plate/hall convolution reverb impulse response.
 */
function createReverbImpulse(ctx: BaseAudioContext, duration = 2.0, decay = 2.6): AudioBuffer {
  const length = Math.max(1, Math.floor(ctx.sampleRate * duration));
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch += 1) {
    const data = buffer.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < length; i += 1) {
      const t = i / length;
      const env = Math.pow(1 - t, decay);
      const raw = (Math.random() * 2 - 1) * env;
      // Gentle damping filter for warm studio plate reverb (not harsh hiss)
      lp = lp * 0.55 + raw * 0.45;
      data[i] = lp * (i < ctx.sampleRate * 0.012 ? i / (ctx.sampleRate * 0.012) : 1);
    }
  }
  return buffer;
}

/**
 * Gentle analog tape soft-clipper curve for loud, warm radio mastering.
 */
function createTapeCurve(drive = 1.35): Float32Array<ArrayBuffer> {
  const samples = 2048;
  const curve = new Float32Array(new ArrayBuffer(samples * 4));
  const norm = Math.tanh(drive);
  for (let i = 0; i < samples; i += 1) {
    const x = (i * 2) / samples - 1;
    curve[i] = Math.tanh(x * drive) / norm;
  }
  return curve;
}

interface StudioBusGraph {
  drumBus: GainNode;
  duckBus: GainNode; // Sidechain-ducked by kicks (chords + bass)
  instrumentSend: GainNode; // Delay + plate reverb send
  vocalInput: GainNode; // Radio vocal processing strip
  reverbSend: GainNode;
  analyser?: AnalyserNode;
  triggerDuck: (time: number) => void;
}

function createStudioMasteringGraph(
  ctx: BaseAudioContext,
  synth: MusicSynthPreset,
  withAnalyser: boolean,
  vocalLevel = 1.0
): StudioBusGraph {
  // === Master Radio Mastering Chain ===
  const masterSum = ctx.createGain();
  masterSum.gain.value = 0.85;

  const hpf = ctx.createBiquadFilter();
  hpf.type = 'highpass';
  hpf.frequency.value = 28;

  const lowShelf = ctx.createBiquadFilter();
  lowShelf.type = 'lowshelf';
  lowShelf.frequency.value = 95;
  lowShelf.gain.value = synth === 'hiphop' || synth === 'synthwave' ? 3.8 : 2.4;

  const presence = ctx.createBiquadFilter();
  presence.type = 'peaking';
  presence.frequency.value = 3400;
  presence.Q.value = 0.9;
  presence.gain.value = 1.5;

  const airShelf = ctx.createBiquadFilter();
  airShelf.type = 'highshelf';
  airShelf.frequency.value = 10500;
  airShelf.gain.value = synth === 'lofi' ? -0.5 : 2.2;

  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = -16;
  compressor.knee.value = 18;
  compressor.ratio.value = 3.6;
  compressor.attack.value = 0.012;
  compressor.release.value = 0.16;

  const tape = ctx.createWaveShaper();
  tape.curve = createTapeCurve(1.28);
  tape.oversample = '2x';

  const masterOut = ctx.createGain();
  masterOut.gain.value = 0.9;

  masterSum.connect(hpf);
  hpf.connect(lowShelf);
  lowShelf.connect(presence);
  presence.connect(airShelf);
  airShelf.connect(compressor);
  compressor.connect(tape);
  tape.connect(masterOut);

  let analyser: AnalyserNode | undefined;
  if (withAnalyser) {
    analyser = ctx.createAnalyser();
    analyser.fftSize = 128;
    analyser.smoothingTimeConstant = 0.78;
    masterOut.connect(analyser);
    analyser.connect(ctx.destination);
  } else {
    masterOut.connect(ctx.destination);
  }

  // === Plate Convolution Reverb ===
  const reverbSend = ctx.createGain();
  reverbSend.gain.value = 0.28;
  const convolver = ctx.createConvolver();
  convolver.buffer = createReverbImpulse(
    ctx,
    synth === 'ambient' ? 2.8 : 1.7,
    synth === 'ambient' ? 2.0 : 2.9
  );
  const reverbReturn = ctx.createGain();
  reverbReturn.gain.value = synth === 'ambient' ? 0.55 : 0.34;
  reverbSend.connect(convolver);
  convolver.connect(reverbReturn);
  reverbReturn.connect(masterSum);

  // === Stereo Ping-Pong Style Delay ===
  const delay = ctx.createDelay(1.0);
  delay.delayTime.value = 0.27;
  const delayFeedback = ctx.createGain();
  delayFeedback.gain.value = synth === 'ambient' ? 0.36 : 0.2;
  const delayFilter = ctx.createBiquadFilter();
  delayFilter.type = 'lowpass';
  delayFilter.frequency.value = 2400;
  const delayReturn = ctx.createGain();
  delayReturn.gain.value = 0.24;

  const instrumentSend = ctx.createGain();
  instrumentSend.gain.value = 1.0;
  instrumentSend.connect(delay);
  delay.connect(delayFilter);
  delayFilter.connect(delayFeedback);
  delayFeedback.connect(delay);
  delayFilter.connect(delayReturn);
  delayReturn.connect(masterSum);
  delayReturn.connect(reverbSend);

  // === Drum Bus ===
  const drumBus = ctx.createGain();
  drumBus.gain.value = 0.92;
  drumBus.connect(masterSum);

  // === Sidechain Ducking Bus (Bass + Chords pump under kick!) ===
  const duckBus = ctx.createGain();
  duckBus.gain.value = 1.0;
  duckBus.connect(masterSum);

  // === Dedicated Radio Vocal Channel Strip ===
  const vocalInput = ctx.createGain();
  vocalInput.gain.value = Math.max(0, Math.min(1.8, vocalLevel * 1.15));

  const vHpf = ctx.createBiquadFilter();
  vHpf.type = 'highpass';
  vHpf.frequency.value = 110;

  const vWarm = ctx.createBiquadFilter();
  vWarm.type = 'peaking';
  vWarm.frequency.value = 260;
  vWarm.Q.value = 1.0;
  vWarm.gain.value = 1.8;

  const vClarity = ctx.createBiquadFilter();
  vClarity.type = 'peaking';
  vClarity.frequency.value = 3200;
  vClarity.Q.value = 1.1;
  vClarity.gain.value = 3.2;

  const vAir = ctx.createBiquadFilter();
  vAir.type = 'highshelf';
  vAir.frequency.value = 8500;
  vAir.gain.value = 2.6;

  const vComp = ctx.createDynamicsCompressor();
  vComp.threshold.value = -20;
  vComp.knee.value = 12;
  vComp.ratio.value = 4.6;
  vComp.attack.value = 0.008;
  vComp.release.value = 0.14;

  const vVerbSend = ctx.createGain();
  vVerbSend.gain.value = 0.14;

  const vDelaySend = ctx.createGain();
  vDelaySend.gain.value = 0.06;

  vocalInput.connect(vHpf);
  vHpf.connect(vWarm);
  vWarm.connect(vClarity);
  vClarity.connect(vAir);
  vAir.connect(vComp);
  vComp.connect(masterSum);
  vComp.connect(vVerbSend);
  vVerbSend.connect(reverbSend);
  vComp.connect(vDelaySend);
  vDelaySend.connect(instrumentSend);

  const triggerDuck = (time: number) => {
    const amount = synth === 'ambient' ? 0.85 : synth === 'synthwave' || synth === 'hiphop' ? 0.48 : 0.62;
    duckBus.gain.cancelScheduledValues(time);
    duckBus.gain.setValueAtTime(1.0, time);
    duckBus.gain.linearRampToValueAtTime(amount, time + 0.015);
    duckBus.gain.exponentialRampToValueAtTime(1.0, time + 0.21);
  };

  return {
    drumBus,
    duckBus,
    instrumentSend,
    vocalInput,
    reverbSend,
    analyser,
    triggerDuck,
  };
}

function triggerKick(ctx: BaseAudioContext, bus: StudioBusGraph, time: number, synth: MusicSynthPreset) {
  // Punchy sub body
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  const startFreq = synth === 'hiphop' ? 165 : synth === 'synthwave' ? 150 : 138;
  const endFreq = synth === 'hiphop' ? 36 : 42;
  osc.frequency.setValueAtTime(startFreq, time);
  osc.frequency.exponentialRampToValueAtTime(endFreq, time + 0.11);

  const decay = synth === 'hiphop' ? 0.38 : synth === 'ambient' ? 0.3 : 0.24;
  gain.gain.setValueAtTime(synth === 'ambient' ? 0.36 : 0.82, time);
  gain.gain.exponentialRampToValueAtTime(0.001, time + decay);

  osc.connect(gain);
  gain.connect(bus.drumBus);
  osc.start(time);
  osc.stop(time + decay + 0.05);

  // Subtle beater click transient for modern punch
  const click = ctx.createOscillator();
  const cGain = ctx.createGain();
  click.type = 'triangle';
  click.frequency.setValueAtTime(900, time);
  click.frequency.exponentialRampToValueAtTime(140, time + 0.022);
  cGain.gain.setValueAtTime(0.26, time);
  cGain.gain.exponentialRampToValueAtTime(0.001, time + 0.028);
  click.connect(cGain);
  cGain.connect(bus.drumBus);
  click.start(time);
  click.stop(time + 0.035);

  bus.triggerDuck(time);
}

function triggerSnare(
  ctx: BaseAudioContext,
  bus: StudioBusGraph,
  noise: AudioBuffer,
  time: number,
  synth: MusicSynthPreset
) {
  const src = ctx.createBufferSource();
  src.buffer = noise;
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(synth === 'lofi' ? 1450 : 2300, time);
  filter.Q.setValueAtTime(0.85, time);

  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.42, time);
  gain.gain.exponentialRampToValueAtTime(0.001, time + (synth === 'synthwave' ? 0.24 : 0.16));

  const verbSend = ctx.createGain();
  verbSend.gain.value = synth === 'synthwave' ? 0.48 : 0.2;

  src.connect(filter);
  filter.connect(gain);
  gain.connect(bus.drumBus);
  gain.connect(verbSend);
  verbSend.connect(bus.reverbSend);
  src.start(time);
  src.stop(time + 0.26);

  // Resonant shell tone
  const body = ctx.createOscillator();
  const bGain = ctx.createGain();
  body.type = 'triangle';
  body.frequency.setValueAtTime(210, time);
  body.frequency.exponentialRampToValueAtTime(105, time + 0.085);
  bGain.gain.setValueAtTime(0.28, time);
  bGain.gain.exponentialRampToValueAtTime(0.001, time + 0.11);
  body.connect(bGain);
  bGain.connect(bus.drumBus);
  body.start(time);
  body.stop(time + 0.12);
}

function triggerHiHat(
  ctx: BaseAudioContext,
  bus: StudioBusGraph,
  noise: AudioBuffer,
  time: number,
  synth: MusicSynthPreset,
  accent: boolean
) {
  const src = ctx.createBufferSource();
  src.buffer = noise;
  const filter = ctx.createBiquadFilter();
  filter.type = 'highpass';
  filter.frequency.setValueAtTime(synth === 'lofi' ? 5600 : 7800, time);

  const gain = ctx.createGain();
  const amp = synth === 'ambient' ? 0.05 : accent ? 0.16 : 0.085;
  gain.gain.setValueAtTime(amp, time);
  gain.gain.exponentialRampToValueAtTime(0.001, time + (accent ? 0.065 : 0.04));

  src.connect(filter);
  filter.connect(gain);
  gain.connect(bus.drumBus);
  src.start(time);
  src.stop(time + 0.075);
}

function triggerClap(ctx: BaseAudioContext, bus: StudioBusGraph, noise: AudioBuffer, time: number) {
  for (let burst = 0; burst < 3; burst += 1) {
    const t = time + burst * 0.011;
    const src = ctx.createBufferSource();
    src.buffer = noise;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1750, t);
    filter.Q.setValueAtTime(1.2, t);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.18, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.095);
    const vSend = ctx.createGain();
    vSend.gain.value = 0.25;
    src.connect(filter);
    filter.connect(gain);
    gain.connect(bus.drumBus);
    gain.connect(vSend);
    vSend.connect(bus.reverbSend);
    src.start(t);
    src.stop(t + 0.11);
  }
}

function triggerBass(
  ctx: BaseAudioContext,
  bus: StudioBusGraph,
  time: number,
  note: string,
  durSec: number,
  velocity: number,
  synth: MusicSynthPreset
) {
  const freq = noteToFrequency(note);
  const sub = ctx.createOscillator();
  const top = ctx.createOscillator();
  const filter = ctx.createBiquadFilter();
  const gain = ctx.createGain();
  const topMix = ctx.createGain();

  sub.type = 'sine';
  sub.frequency.setValueAtTime(freq, time);
  top.type = synth === 'chiptune' ? 'square' : synth === 'synthwave' || synth === 'funk' ? 'sawtooth' : 'triangle';
  top.frequency.setValueAtTime(freq * (synth === 'hiphop' ? 1 : 2), time);
  topMix.gain.value = synth === 'hiphop' ? 0.25 : 0.36;

  filter.type = 'lowpass';
  filter.frequency.setValueAtTime(synth === 'synthwave' ? 760 : synth === 'funk' ? 1100 : 440, time);
  filter.frequency.exponentialRampToValueAtTime(210, time + Math.max(0.08, durSec * 0.7));
  filter.Q.setValueAtTime(1.8, time);

  const amp = Math.max(0.08, Math.min(0.42, velocity * 0.36));
  gain.gain.setValueAtTime(0.001, time);
  gain.gain.linearRampToValueAtTime(amp, time + 0.012);
  gain.gain.setValueAtTime(amp * 0.85, time + Math.max(0.02, durSec * 0.65));
  gain.gain.exponentialRampToValueAtTime(0.001, time + durSec + 0.06);

  sub.connect(gain);
  top.connect(topMix);
  topMix.connect(filter);
  filter.connect(gain);
  gain.connect(bus.duckBus);

  sub.start(time);
  top.start(time);
  sub.stop(time + durSec + 0.08);
  top.stop(time + durSec + 0.08);
}

function triggerChord(
  ctx: BaseAudioContext,
  bus: StudioBusGraph,
  time: number,
  notes: string[],
  durSec: number,
  synth: MusicSynthPreset
) {
  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.setValueAtTime(
    synth === 'ambient' ? 1200 : synth === 'lofi' ? 1550 : synth === 'synthwave' ? 2400 : 2800,
    time
  );

  const gain = ctx.createGain();
  const peak = synth === 'chiptune' ? 0.055 : 0.145 / Math.max(1, Math.sqrt(notes.length));
  const attack = synth === 'ambient' ? 0.38 : synth === 'piano' || synth === 'acoustic' ? 0.018 : 0.1;
  gain.gain.setValueAtTime(0.001, time);
  gain.gain.linearRampToValueAtTime(peak, time + attack);
  gain.gain.setValueAtTime(peak * 0.78, time + Math.max(attack + 0.05, durSec * 0.74));
  gain.gain.exponentialRampToValueAtTime(0.001, time + durSec + 0.32);

  const verbSend = ctx.createGain();
  verbSend.gain.value = 0.38;

  filter.connect(gain);
  gain.connect(bus.duckBus);
  gain.connect(verbSend);
  verbSend.connect(bus.reverbSend);

  // Stereo detuned chorus voices per chord note for wide lush radio sound
  notes.forEach((n, idx) => {
    const freq = noteToFrequency(n);
    const panPos = notes.length > 1 ? -0.55 + (idx / (notes.length - 1)) * 1.1 : 0;
    const panner = typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : null;
    if (panner) {
      panner.pan.value = panPos;
      panner.connect(filter);
    }
    const target = panner ?? filter;

    const oscA = ctx.createOscillator();
    const oscB = ctx.createOscillator();
    oscA.type =
      synth === 'chiptune'
        ? 'square'
        : synth === 'synthwave'
          ? 'sawtooth'
          : synth === 'piano' || synth === 'acoustic' || synth === 'lofi'
            ? 'triangle'
            : 'sine';
    oscB.type = 'sine';
    oscA.frequency.setValueAtTime(freq, time);
    oscB.frequency.setValueAtTime(freq * (synth === 'lofi' || synth === 'piano' ? 2 : 1), time);
    oscA.detune.setValueAtTime(synth === 'lofi' ? -7 : -4, time);
    oscB.detune.setValueAtTime(synth === 'lofi' ? 7 : 5, time);

    const bMix = ctx.createGain();
    bMix.gain.value = synth === 'lofi' || synth === 'piano' ? 0.22 : 0.42;

    oscA.connect(target);
    oscB.connect(bMix);
    bMix.connect(target);

    oscA.start(time);
    oscB.start(time);
    oscA.stop(time + durSec + 0.36);
    oscB.stop(time + durSec + 0.36);
  });
}

function triggerMelodyNote(
  ctx: BaseAudioContext,
  bus: StudioBusGraph,
  time: number,
  note: string,
  durSec: number,
  velocity: number,
  synth: MusicSynthPreset,
  hasVocals: boolean
) {
  const freq = noteToFrequency(note);
  const osc = ctx.createOscillator();
  const osc2 = ctx.createOscillator();
  const filter = ctx.createBiquadFilter();
  const gain = ctx.createGain();

  osc.type =
    synth === 'chiptune'
      ? 'square'
      : synth === 'synthwave' || synth === 'funk'
        ? 'sawtooth'
        : synth === 'ambient'
          ? 'sine'
          : 'triangle';
  osc2.type = 'sine';

  osc.frequency.setValueAtTime(freq, time);
  osc2.frequency.setValueAtTime(freq * 2, time);
  osc2.detune.setValueAtTime(5, time);

  // Subtle musical vibrato
  const lfo = ctx.createOscillator();
  const lfoGain = ctx.createGain();
  lfo.frequency.value = 5.4;
  lfoGain.gain.value = freq * 0.0045;
  lfo.connect(lfoGain);
  lfoGain.connect(osc.frequency);

  filter.type = 'lowpass';
  const bright = synth === 'lofi' ? 1750 : synth === 'synthwave' ? 3500 : 2800;
  filter.frequency.setValueAtTime(bright, time);
  filter.frequency.exponentialRampToValueAtTime(Math.max(520, bright * 0.45), time + durSec);

  // Tuck instrumental lead slightly back when vocals are active so the voice shines up front!
  const vocalDuckFactor = hasVocals ? 0.55 : 1.0;
  const amp = Math.max(0.04, Math.min(0.24, velocity * 0.2 * vocalDuckFactor));
  gain.gain.setValueAtTime(0.001, time);
  gain.gain.linearRampToValueAtTime(amp, time + (synth === 'ambient' ? 0.07 : 0.015));
  gain.gain.exponentialRampToValueAtTime(0.001, time + durSec + 0.18);

  const mix2 = ctx.createGain();
  mix2.gain.value = 0.18;

  const verbSend = ctx.createGain();
  verbSend.gain.value = 0.3;

  const delaySend = ctx.createGain();
  delaySend.gain.value = 0.24;

  osc.connect(filter);
  osc2.connect(mix2);
  mix2.connect(filter);
  filter.connect(gain);
  gain.connect(bus.duckBus);
  gain.connect(verbSend);
  verbSend.connect(bus.reverbSend);
  gain.connect(delaySend);
  delaySend.connect(bus.instrumentSend);

  lfo.start(time);
  osc.start(time);
  osc2.start(time);
  lfo.stop(time + durSec + 0.22);
  osc.stop(time + durSec + 0.22);
  osc2.stop(time + durSec + 0.22);
}

function scheduleStep(
  ctx: BaseAudioContext,
  bus: StudioBusGraph,
  noise: AudioBuffer,
  song: GeneratedMusicTrack,
  step: number,
  time: number,
  stepSec: number,
  muted: TrackMuteState,
  hasActiveVocals: boolean
) {
  // Subtle groove swing on odd eighth notes
  const swing = song.synth === 'lofi' || song.synth === 'hiphop' || song.synth === 'funk' ? stepSec * 0.1 : 0;
  const t = step % 2 === 1 ? time + swing : time;

  if (!muted.drums) {
    if (song.drums.kick.includes(step)) triggerKick(ctx, bus, t, song.synth);
    if (song.drums.snare.includes(step)) triggerSnare(ctx, bus, noise, t, song.synth);
    if (song.drums.hihat.includes(step)) triggerHiHat(ctx, bus, noise, t, song.synth, step % 4 === 0);
    if (song.drums.clap?.includes(step)) triggerClap(ctx, bus, noise, t);
  }
  if (!muted.bass) {
    for (const ev of song.bass) {
      if (ev.step === step) {
        triggerBass(ctx, bus, t, ev.note, ev.duration * stepSec, ev.velocity ?? 0.88, song.synth);
      }
    }
  }
  if (!muted.chords) {
    for (const ch of song.chords) {
      if (ch.step === step) {
        triggerChord(ctx, bus, t, ch.notes, ch.duration * stepSec, song.synth);
      }
    }
  }
  if (!muted.melody) {
    for (const ev of song.melody) {
      if (ev.step === step) {
        triggerMelodyNote(
          ctx,
          bus,
          t,
          ev.note,
          ev.duration * stepSec,
          ev.velocity ?? 0.84,
          song.synth,
          hasActiveVocals
        );
      }
    }
  }
}

export async function decodeVocalBlob(blob: Blob): Promise<AudioBuffer> {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as {webkitAudioContext: typeof AudioContext}).webkitAudioContext;
  const ctx = new AudioCtx();
  try {
    const ab = await blob.arrayBuffer();
    return await ctx.decodeAudioData(ab.slice(0));
  } finally {
    void ctx.close().catch(() => undefined);
  }
}

export interface PlaybackController {
  stop: () => void;
  setMuted: (next: TrackMuteState) => void;
  setBpm: (bpm: number) => void;
  setVocalLevel: (level: number) => void;
  analyser: AnalyserNode;
}

export function startSongPlayback(
  song: GeneratedMusicTrack,
  options: {
    initialBpm: number;
    muted: TrackMuteState;
    loop: boolean;
    vocalBuffer?: AudioBuffer | null;
    vocalLevel?: number;
    onStep: (step: number) => void;
    onEnd: () => void;
  }
): PlaybackController {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as {webkitAudioContext: typeof AudioContext}).webkitAudioContext;
  const ctx = new AudioCtx();
  if (ctx.state === 'suspended') {
    void ctx.resume();
  }

  const bus = createStudioMasteringGraph(ctx, song.synth, true, options.vocalLevel ?? 1.0);
  const noise = createNoiseBuffer(ctx, 0.5);

  let currentBpm = options.initialBpm;
  let currentMuted = {...options.muted};
  let currentVocalLevel = options.vocalLevel ?? 1.0;
  let stopped = false;
  let currentStep = 0;
  let loopCount = 0;
  let timerId: number | null = null;
  let vocalSource: AudioBufferSourceNode | null = null;

  const updateVocalGain = () => {
    const target = currentMuted.vocals ? 0 : Math.max(0, Math.min(1.8, currentVocalLevel * 1.15));
    bus.vocalInput.gain.setTargetAtTime(target, ctx.currentTime, 0.03);
  };

  const startVocalPass = () => {
    if (!options.vocalBuffer || stopped) return;
    try {
      vocalSource?.stop();
    } catch {
      // Ignore
    }
    const src = ctx.createBufferSource();
    src.buffer = options.vocalBuffer;
    src.connect(bus.vocalInput);
    const introSec = Math.min(1.6, (60 / Math.max(60, currentBpm)) * 2); // 2-beat intro groove
    src.start(ctx.currentTime + introSec);
    vocalSource = src;
    updateVocalGain();
  };

  const totalLoopsNeeded = options.vocalBuffer
    ? Math.max(
        2,
        Math.ceil(
          (options.vocalBuffer.duration + 2.4) / ((60 / Math.max(60, currentBpm) / 2) * 32)
        )
      )
    : 2;

  startVocalPass();

  const tick = () => {
    if (stopped) return;
    const stepSec = 60 / Math.max(60, Math.min(170, currentBpm)) / 2;
    const hasActiveVocals = Boolean(options.vocalBuffer && !currentMuted.vocals);
    scheduleStep(ctx, bus, noise, song, currentStep, ctx.currentTime + 0.02, stepSec, currentMuted, hasActiveVocals);
    options.onStep(currentStep);

    currentStep += 1;
    if (currentStep >= 32) {
      currentStep = 0;
      loopCount += 1;
      if (loopCount >= totalLoopsNeeded) {
        if (!options.loop) {
          timerId = window.setTimeout(() => {
            if (!stopped) {
              stop();
              options.onEnd();
            }
          }, stepSec * 1000 + 800);
          return;
        }
        loopCount = 0;
        startVocalPass();
      }
    }

    timerId = window.setTimeout(tick, stepSec * 1000);
  };

  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (timerId !== null) window.clearTimeout(timerId);
    try {
      vocalSource?.stop();
    } catch {
      // Ignore
    }
    try {
      void ctx.close();
    } catch {
      // Ignore
    }
  };

  tick();

  return {
    stop,
    setMuted: (next) => {
      currentMuted = {...next};
      updateVocalGain();
    },
    setBpm: (bpm) => {
      currentBpm = bpm;
    },
    setVocalLevel: (level) => {
      currentVocalLevel = level;
      updateVocalGain();
    },
    analyser: bus.analyser!,
  };
}

function encodeWavPcm16(buffer: AudioBuffer): Blob {
  const numChannels = Math.min(2, buffer.numberOfChannels);
  const sampleRate = buffer.sampleRate;
  const length = buffer.length;
  const dataSize = length * numChannels * 2;
  const out = new ArrayBuffer(44 + dataSize);
  const view = new DataView(out);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * 2, true);
  view.setUint16(32, numChannels * 2, true);
  view.setUint16(34, 16, true);
  writeString(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < length; i += 1) {
    for (let ch = 0; ch < numChannels; ch += 1) {
      const sample = Math.max(-1, Math.min(1, buffer.getChannelData(ch)[i]));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }

  return new Blob([out], {type: 'audio/wav'});
}

/**
 * Renders the complete radio-mastered song (beat + vocals + reverb + compression)
 * into a downloadable 44.1kHz stereo .wav audio file.
 */
export async function renderSongToWavBlob(
  song: GeneratedMusicTrack,
  bpm: number,
  muted: TrackMuteState,
  vocalBuffer?: AudioBuffer | null,
  vocalLevel = 1.0
): Promise<Blob> {
  const sampleRate = 44100;
  const stepSec = 60 / Math.max(60, Math.min(170, bpm)) / 2;
  const barSec = 32 * stepSec;
  const introSec = vocalBuffer ? Math.min(1.6, (60 / Math.max(60, bpm)) * 2) : 0;
  const loops = vocalBuffer
    ? Math.max(2, Math.ceil((vocalBuffer.duration + introSec + 1.5) / barSec))
    : 2;
  const totalSec = loops * barSec + 1.8;
  const totalFrames = Math.ceil(totalSec * sampleRate);

  const offline = new OfflineAudioContext(2, totalFrames, sampleRate);
  const bus = createStudioMasteringGraph(offline, song.synth, false, muted.vocals ? 0 : vocalLevel);
  const noise = createNoiseBuffer(offline, 0.5);
  const hasActiveVocals = Boolean(vocalBuffer && !muted.vocals);

  for (let l = 0; l < loops; l += 1) {
    for (let s = 0; s < 32; s += 1) {
      const time = (l * 32 + s) * stepSec + 0.02;
      scheduleStep(offline, bus, noise, song, s, time, stepSec, muted, hasActiveVocals);
    }
  }

  if (vocalBuffer && !muted.vocals) {
    const src = offline.createBufferSource();
    src.buffer = vocalBuffer;
    src.connect(bus.vocalInput);
    src.start(introSec + 0.02);
  }

  const rendered = await offline.startRendering();
  return encodeWavPcm16(rendered);
}
