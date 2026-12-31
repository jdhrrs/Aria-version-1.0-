export type AmbientPreset = 'off' | 'warm-room' | 'rain' | 'night-air';

class SoundEngine {
  private ctx: AudioContext | null = null;
  private ambientGain: GainNode | null = null;
  private ambientNodes: AudioNode[] = [];
  private currentPreset: AmbientPreset = 'off';
  private ambientVolume = 0.35;
  private thinkingGain: GainNode | null = null;
  private thinkingNodes: AudioNode[] = [];
  private thinkingTimer: number | null = null;
  private thinkingActive = false;
  private thinkingStep = 0;

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as {webkitAudioContext: typeof AudioContext}).webkitAudioContext;
      if (!AudioCtx) return null;
      if (!this.ctx) {
        this.ctx = new AudioCtx();
      }
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return this.ctx;
    } catch {
      return null;
    }
  }

  public unlock() {
    this.ensureContext();
  }

  private playTone(
    freqStart: number,
    freqEnd: number,
    durationSec: number,
    gainPeak: number,
    type: OscillatorType = 'sine',
    delaySec = 0
  ) {
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime + delaySec;
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freqStart, now);
    if (freqEnd !== freqStart) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), now + durationSec);
    }

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1800, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(gainPeak, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc.stop(now + durationSec + 0.02);
  }

  public playClick() {
    this.playTone(430, 240, 0.038, 0.028, 'sine');
  }

  public playSwitch() {
    this.playTone(520, 620, 0.042, 0.022, 'triangle');
  }

  public playListenStart() {
    this.playTone(329.63, 329.63, 0.14, 0.036, 'sine', 0);
    this.playTone(493.88, 493.88, 0.2, 0.034, 'sine', 0.065);
  }

  public playListenStop() {
    this.playTone(493.88, 369.99, 0.14, 0.03, 'sine', 0);
  }

  public playReplyReady() {
    this.playTone(587.33, 587.33, 0.24, 0.024, 'sine', 0);
    this.playTone(880, 880, 0.28, 0.014, 'sine', 0.045);
  }

  public playError() {
    this.playTone(220, 196, 0.12, 0.028, 'sine', 0);
    this.playTone(196, 174, 0.15, 0.022, 'sine', 0.11);
  }

  private createNoiseBuffer(ctx: AudioContext, seconds = 3, brown = true): AudioBuffer {
    const sampleRate = ctx.sampleRate;
    const length = sampleRate * seconds;
    const buffer = ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);

    let lastOut = 0;
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;

    for (let i = 0; i < length; i += 1) {
      const white = Math.random() * 2 - 1;
      if (brown) {
        data[i] = (lastOut + 0.02 * white) / 1.02;
        lastOut = data[i];
        data[i] *= 2.8;
      } else {
        // Pink-ish soft filter for rain
        b0 = 0.997 * b0 + white * 0.029;
        b1 = 0.985 * b1 + white * 0.032;
        b2 = 0.95 * b2 + white * 0.048;
        data[i] = (b0 + b1 + b2 + white * 0.06) * 1.4;
      }
    }
    return buffer;
  }

  private teardownAmbient() {
    const oldNodes = this.ambientNodes;
    const oldGain = this.ambientGain;
    this.ambientNodes = [];
    this.ambientGain = null;

    if (oldGain && this.ctx) {
      const now = this.ctx.currentTime;
      oldGain.gain.cancelScheduledValues(now);
      oldGain.gain.setTargetAtTime(0.0001, now, 0.18);
      window.setTimeout(() => {
        oldNodes.forEach((node) => {
          try {
            if ('stop' in node && typeof (node as AudioScheduledSourceNode).stop === 'function') {
              (node as AudioScheduledSourceNode).stop();
            }
            node.disconnect();
          } catch {
            // Ignore already stopped nodes
          }
        });
        try {
          oldGain.disconnect();
        } catch {
          // Ignore
        }
      }, 650);
    }
  }

  private scaledAmbientGain(volume: number, preset: AmbientPreset): number {
    const clamped = Math.max(0, Math.min(1, volume));
    if (preset === 'rain') return clamped * 0.095;
    if (preset === 'warm-room') return clamped * 0.075;
    if (preset === 'night-air') return clamped * 0.055;
    return 0;
  }

  public setAmbientVolume(volume: number) {
    this.ambientVolume = volume;
    if (this.ambientGain && this.ctx && this.currentPreset !== 'off') {
      const target = Math.max(0.0001, this.scaledAmbientGain(volume, this.currentPreset));
      this.ambientGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.08);
    }
  }

  public setAmbient(preset: AmbientPreset, volume: number) {
    this.ambientVolume = volume;

    if (preset === this.currentPreset) {
      this.setAmbientVolume(volume);
      return;
    }

    this.currentPreset = preset;
    this.teardownAmbient();

    if (preset === 'off') return;

    const ctx = this.ensureContext();
    if (!ctx) return;

    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(0.0001, ctx.currentTime);
    masterGain.connect(ctx.destination);
    this.ambientGain = masterGain;

    const nodes: AudioNode[] = [];

    if (preset === 'warm-room') {
      const src = ctx.createBufferSource();
      src.buffer = this.createNoiseBuffer(ctx, 4, true);
      src.loop = true;

      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 340;

      const warmPad = ctx.createOscillator();
      warmPad.type = 'sine';
      warmPad.frequency.value = 110;
      const padGain = ctx.createGain();
      padGain.gain.value = 0.09;

      src.connect(filter);
      filter.connect(masterGain);
      warmPad.connect(padGain);
      padGain.connect(masterGain);

      src.start();
      warmPad.start();
      nodes.push(src, filter, warmPad, padGain);
    } else if (preset === 'rain') {
      const src = ctx.createBufferSource();
      src.buffer = this.createNoiseBuffer(ctx, 4, false);
      src.loop = true;

      const lowpass = ctx.createBiquadFilter();
      lowpass.type = 'lowpass';
      lowpass.frequency.value = 1450;

      const highpass = ctx.createBiquadFilter();
      highpass.type = 'highpass';
      highpass.frequency.value = 260;

      const lfo = ctx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.value = 0.14;
      const lfoDepth = ctx.createGain();
      lfoDepth.gain.value = 280;

      lfo.connect(lfoDepth);
      lfoDepth.connect(lowpass.frequency);

      src.connect(highpass);
      highpass.connect(lowpass);
      lowpass.connect(masterGain);

      src.start();
      lfo.start();
      nodes.push(src, highpass, lowpass, lfo, lfoDepth);
    } else if (preset === 'night-air') {
      const oscA = ctx.createOscillator();
      oscA.type = 'sine';
      oscA.frequency.value = 146.83; // D3

      const oscB = ctx.createOscillator();
      oscB.type = 'sine';
      oscB.frequency.value = 220.0; // A3

      const mix = ctx.createGain();
      mix.gain.value = 0.35;

      const breeze = ctx.createBufferSource();
      breeze.buffer = this.createNoiseBuffer(ctx, 4, true);
      breeze.loop = true;
      const breezeFilter = ctx.createBiquadFilter();
      breezeFilter.type = 'bandpass';
      breezeFilter.frequency.value = 280;
      breezeFilter.Q.value = 0.6;
      const breezeGain = ctx.createGain();
      breezeGain.gain.value = 0.55;

      oscA.connect(mix);
      oscB.connect(mix);
      mix.connect(masterGain);
      breeze.connect(breezeFilter);
      breezeFilter.connect(breezeGain);
      breezeGain.connect(masterGain);

      oscA.start();
      oscB.start();
      breeze.start();
      nodes.push(oscA, oscB, mix, breeze, breezeFilter, breezeGain);
    }

    this.ambientNodes = nodes;
    const target = Math.max(0.0001, this.scaledAmbientGain(this.ambientVolume, preset));
    masterGain.gain.setTargetAtTime(target, ctx.currentTime, 0.35);
  }

  private playThinkingPulse() {
    const notes = [293.66, 369.99, 440.0, 369.99]; // D4, F#4, A4, F#4
    const freq = notes[this.thinkingStep % notes.length];
    this.thinkingStep += 1;
    this.playTone(freq, freq * 1.004, 0.55, 0.018, 'sine', 0);
  }

  public previewThinking() {
    this.playTone(293.66, 293.66, 0.36, 0.02, 'sine', 0);
    this.playTone(440.0, 440.0, 0.42, 0.016, 'sine', 0.22);
  }

  public startThinking() {
    if (this.thinkingActive) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    this.thinkingActive = true;
    this.thinkingStep = 0;

    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(0.0001, ctx.currentTime);
    masterGain.connect(ctx.destination);

    const pad = ctx.createOscillator();
    pad.type = 'sine';
    pad.frequency.value = 146.83; // Soft D3 floor

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 520;

    const lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = 0.55;
    const lfoDepth = ctx.createGain();
    lfoDepth.gain.value = 0.0055;

    const baseGain = ctx.createGain();
    baseGain.gain.value = 0.012;

    lfo.connect(lfoDepth);
    lfoDepth.connect(baseGain.gain);

    pad.connect(filter);
    filter.connect(baseGain);
    baseGain.connect(masterGain);

    pad.start();
    lfo.start();

    this.thinkingGain = masterGain;
    this.thinkingNodes = [pad, filter, lfo, lfoDepth, baseGain];

    masterGain.gain.setTargetAtTime(1, ctx.currentTime, 0.18);

    this.playThinkingPulse();
    this.thinkingTimer = window.setInterval(() => {
      if (!this.thinkingActive) return;
      this.playThinkingPulse();
    }, 950);
  }

  public stopThinking() {
    this.thinkingActive = false;
    if (this.thinkingTimer !== null) {
      window.clearInterval(this.thinkingTimer);
      this.thinkingTimer = null;
    }

    const oldGain = this.thinkingGain;
    const oldNodes = this.thinkingNodes;
    this.thinkingGain = null;
    this.thinkingNodes = [];

    if (oldGain && this.ctx) {
      const now = this.ctx.currentTime;
      oldGain.gain.cancelScheduledValues(now);
      oldGain.gain.setTargetAtTime(0.0001, now, 0.09);
      window.setTimeout(() => {
        oldNodes.forEach((node) => {
          try {
            if ('stop' in node && typeof (node as AudioScheduledSourceNode).stop === 'function') {
              (node as AudioScheduledSourceNode).stop();
            }
            node.disconnect();
          } catch {
            // Ignore already stopped nodes
          }
        });
        try {
          oldGain.disconnect();
        } catch {
          // Ignore
        }
      }, 360);
    }
  }

  public dispose() {
    this.stopThinking();
    this.currentPreset = 'off';
    this.teardownAmbient();
  }
}

export const soundEngine = new SoundEngine();
