import {useCallback, useEffect, useRef, useState} from 'react';
import {apiFetch} from '../lib/apiClient';
import {Mood, VoiceId} from '../types';

interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  [index: number]: {readonly transcript: string};
}

interface SpeechRecognitionEventLike extends Event {
  readonly resultIndex: number;
  readonly results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: Event & {error?: string}) => void) | null;
  onend: (() => void) | null;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

export interface SpeechShape {
  jaw: number;
  spread: number;
  round: number;
}

const ZERO_SPEECH_SHAPE: SpeechShape = {jaw: 0, spread: 0, round: 0};

interface UseVoiceEngineOptions {
  voice: VoiceId;
  engine: 'studio' | 'device';
  handsFree: boolean;
  onFinalTranscript: (text: string) => void;
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = window.atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

export function useVoiceEngine({
  voice,
  engine,
  handsFree,
  onFinalTranscript,
}: UseVoiceEngineOptions) {
  const [isListening, setIsListening] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isSynthesizing, setIsSynthesizing] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [audioLevel, setAudioLevel] = useState(0);
  const [speechShape, setSpeechShape] = useState<SpeechShape>(ZERO_SPEECH_SHAPE);
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);
  const scheduledSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const analyserRef = useRef<AnalyserNode | null>(null);
  const rafRef = useRef<number | null>(null);
  const synthTimerRef = useRef<number | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const handsFreeRef = useRef(handsFree);
  const onTranscriptRef = useRef(onFinalTranscript);
  const manualStopRef = useRef(false);
  const studioCooldownUntilRef = useRef(0);

  useEffect(() => {
    handsFreeRef.current = handsFree;
  }, [handsFree]);

  useEffect(() => {
    onTranscriptRef.current = onFinalTranscript;
  }, [onFinalTranscript]);

  const speechSupported =
    typeof window !== 'undefined' &&
    Boolean(
      (window as unknown as {SpeechRecognition?: SpeechRecognitionCtor}).SpeechRecognition ||
        (window as unknown as {webkitSpeechRecognition?: SpeechRecognitionCtor})
          .webkitSpeechRecognition
    );

  const unlockAudio = useCallback(() => {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as {webkitAudioContext: typeof AudioContext}).webkitAudioContext;
      if (!AudioCtx) return;
      if (!audioCtxRef.current) {
        audioCtxRef.current = new AudioCtx();
      }
      if (audioCtxRef.current.state === 'suspended') {
        void audioCtxRef.current.resume();
      }
    } catch {
      // Ignore autoplay unlock errors
    }
  }, []);

  const clearAudioMeter = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (synthTimerRef.current !== null) {
      window.clearInterval(synthTimerRef.current);
      synthTimerRef.current = null;
    }
    if (analyserRef.current) {
      try {
        analyserRef.current.disconnect();
      } catch {
        // Ignore already disconnected node
      }
      analyserRef.current = null;
    }
    setAudioLevel(0);
    setSpeechShape(ZERO_SPEECH_SHAPE);
  }, []);

  const stopSpeaking = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    if (sourceRef.current) {
      try {
        sourceRef.current.onended = null;
        sourceRef.current.stop();
        sourceRef.current.disconnect();
      } catch {
        // Ignore already stopped nodes
      }
      sourceRef.current = null;
    }
    if (scheduledSourcesRef.current.size > 0) {
      for (const src of scheduledSourcesRef.current) {
        try {
          src.onended = null;
          src.stop();
          src.disconnect();
        } catch {
          // Ignore already stopped nodes
        }
      }
      scheduledSourcesRef.current.clear();
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
        window.speechSynthesis.cancel();
      }
    }
    clearAudioMeter();
    setIsSynthesizing(false);
    setIsSpeaking(false);
  }, [clearAudioMeter]);

  const speakWithDeviceVoice = useCallback(
    (text: string) => {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
        setVoiceNotice('Voice playback is not supported in this browser.');
        return;
      }

      if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
        window.speechSynthesis.cancel();
      }
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = 'en-US';
      utterance.rate = 0.98;
      utterance.pitch = 1.03;

      const voices = window.speechSynthesis.getVoices();
      const preferred =
        voices.find(
          (v) =>
            v.lang.startsWith('en') &&
            /aria|samantha|victoria|karen|zira|google us english|natural/i.test(v.name)
        ) || voices.find((v) => v.lang.startsWith('en'));
      if (preferred) {
        utterance.voice = preferred;
      }

      let wordImpulse = 0;
      let targetSpread = 0.15;
      let targetRound = 0.1;
      let boundarySupported = false;

      utterance.onboundary = (ev) => {
        boundarySupported = true;
        const slice = text.slice(ev.charIndex, ev.charIndex + (ev.charLength || 6)).toLowerCase();
        wordImpulse = 0.72 + Math.random() * 0.2;
        if (/[ouw]/.test(slice)) {
          targetRound = 0.7;
          targetSpread = 0.05;
        } else if (/[eiy]/.test(slice)) {
          targetSpread = 0.72;
          targetRound = 0.08;
        } else {
          targetSpread = 0.25;
          targetRound = 0.2;
        }
      };

      utterance.onstart = () => {
        setIsSpeaking(true);
        let phase = 0;
        let smoothJaw = 0;
        let smoothSpread = 0;
        let smoothRound = 0;
        synthTimerRef.current = window.setInterval(() => {
          phase += 0.36;
          if (boundarySupported) {
            wordImpulse = Math.max(0, wordImpulse * 0.72);
            const syllablePulse = wordImpulse * (0.65 + 0.35 * Math.max(0, Math.sin(phase * 1.4)));
            smoothJaw += (syllablePulse - smoothJaw) * 0.48;
          } else {
            const phraseGate = Math.sin(phase * 0.26) > -0.62 ? 1 : 0;
            const wave =
              phraseGate *
              (Math.max(0, Math.sin(phase)) * 0.5 + Math.max(0, Math.sin(phase * 1.72)) * 0.24);
            smoothJaw += (wave - smoothJaw) * 0.45;
            targetSpread = 0.25 + 0.35 * Math.max(0, Math.cos(phase * 0.7));
            targetRound = 0.15 + 0.35 * Math.max(0, Math.sin(phase * 0.52));
          }
          smoothSpread += (targetSpread - smoothSpread) * 0.3;
          smoothRound += (targetRound - smoothRound) * 0.3;
          const level = Math.min(0.88, smoothJaw);
          setAudioLevel(level);
          setSpeechShape({
            jaw: level,
            spread: smoothSpread * Math.min(1, level * 1.6),
            round: smoothRound * Math.min(1, level * 1.6),
          });
        }, 50);
      };

      utterance.onend = () => {
        clearAudioMeter();
        setIsSpeaking(false);
      };

      utterance.onerror = () => {
        clearAudioMeter();
        setIsSpeaking(false);
      };

      window.speechSynthesis.speak(utterance);
    },
    [clearAudioMeter]
  );

  const speak = useCallback(
    async (text: string, mood: Mood = 'neutral') => {
      const cleaned = text.trim();
      if (!cleaned) return;

      stopSpeaking();
      setVoiceNotice(null);

      if (engine === 'device') {
        speakWithDeviceVoice(cleaned);
        return;
      }

      if (Date.now() < studioCooldownUntilRef.current) {
        setVoiceNotice('Daily studio voice limit reached — using fast device voice.');
        speakWithDeviceVoice(cleaned);
        return;
      }

      const controller = new AbortController();
      abortControllerRef.current = controller;
      setIsSynthesizing(true);
      let timedOut = false;
      let firstChunkTimer: number | null = window.setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, 4000);
      const clearFirstChunkTimer = () => {
        if (firstChunkTimer !== null) {
          window.clearTimeout(firstChunkTimer);
          firstChunkTimer = null;
        }
      };

      const ensureAudioContext = async () => {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as {webkitAudioContext: typeof AudioContext}).webkitAudioContext;
        if (!audioCtxRef.current) {
          audioCtxRef.current = new AudioCtx();
        }
        const ctx = audioCtxRef.current;
        if (ctx.state === 'suspended') {
          await ctx.resume();
        }
        return ctx;
      };

      const startAnalyserMeter = (ctx: AudioContext) => {
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.42;
        analyserRef.current = analyser;
        analyser.connect(ctx.destination);

        const dataArray = new Uint8Array(analyser.frequencyBinCount);
        const freqArray = new Uint8Array(analyser.frequencyBinCount);
        const binHz = ctx.sampleRate / analyser.fftSize;
        const lowStart = Math.max(1, Math.floor(250 / binHz));
        const lowEnd = Math.min(freqArray.length - 1, Math.ceil(900 / binHz));
        const midEnd = Math.min(freqArray.length - 1, Math.ceil(2400 / binHz));
        const highEnd = Math.min(freqArray.length - 1, Math.ceil(4600 / binHz));

        const pump = () => {
          if (!analyserRef.current) return;
          analyserRef.current.getByteTimeDomainData(dataArray);
          analyserRef.current.getByteFrequencyData(freqArray);

          let sumSq = 0;
          for (let i = 0; i < dataArray.length; i += 1) {
            const norm = (dataArray[i] - 128) / 128;
            sumSq += norm * norm;
          }
          const rms = Math.sqrt(sumSq / dataArray.length);
          const gated = Math.max(0, rms - 0.032);
          const scaled = gated > 0 ? Math.min(1, Math.pow(gated * 3.15, 0.85)) : 0;

          let lowEnergy = 0;
          let midEnergy = 0;
          let highEnergy = 0;
          for (let i = lowStart; i <= lowEnd; i += 1) lowEnergy += freqArray[i];
          for (let i = lowEnd + 1; i <= midEnd; i += 1) midEnergy += freqArray[i];
          for (let i = midEnd + 1; i <= highEnd; i += 1) highEnergy += freqArray[i];
          lowEnergy /= Math.max(1, lowEnd - lowStart + 1) * 255;
          midEnergy /= Math.max(1, midEnd - lowEnd) * 255;
          highEnergy /= Math.max(1, highEnd - midEnd) * 255;

          const totalFreq = lowEnergy + midEnergy + highEnergy + 0.0001;
          const sibilantRatio = highEnergy / totalFreq;
          const spreadRatio = midEnergy / totalFreq;
          const roundRatio = lowEnergy / totalFreq;

          const jaw = scaled * (1 - Math.min(0.55, sibilantRatio * 1.15));
          const spread = Math.min(1, spreadRatio * 1.65) * scaled;
          const round = Math.min(1, Math.max(0, (roundRatio - 0.35) * 1.9)) * scaled;

          setAudioLevel(scaled);
          setSpeechShape({jaw, spread, round});
          rafRef.current = requestAnimationFrame(pump);
        };
        rafRef.current = requestAnimationFrame(pump);
        return analyser;
      };

      try {
        const ctx = await ensureAudioContext();
        const streamRes = await apiFetch('/api/tts-stream', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({text: cleaned, voice, mood}),
          signal: controller.signal,
        });

        if (streamRes.status === 429) {
          clearFirstChunkTimer();
          studioCooldownUntilRef.current = Date.now() + 5 * 60 * 1000;
          setIsSynthesizing(false);
          setVoiceNotice('Daily studio voice limit reached — using fast device voice.');
          speakWithDeviceVoice(cleaned);
          return;
        }

        if (streamRes.ok && streamRes.body) {
          const sampleRate = Number(streamRes.headers.get('X-Audio-Sample-Rate')) || 24000;
          const reader = streamRes.body.getReader();
          let analyser: AnalyserNode | null = null;
          let nextStartTime = 0;
          let carryByte: number | null = null;
          let startedPlayback = false;
          let streamEnded = false;

          const finishIfDone = () => {
            if (streamEnded && scheduledSourcesRef.current.size === 0) {
              clearAudioMeter();
              setIsSpeaking(false);
            }
          };

          const enqueuePcmBytes = (rawChunk: Uint8Array) => {
            let bytes = rawChunk;
            if (carryByte !== null) {
              const merged = new Uint8Array(rawChunk.length + 1);
              merged[0] = carryByte;
              merged.set(rawChunk, 1);
              bytes = merged;
              carryByte = null;
            }
            if (bytes.length % 2 === 1) {
              carryByte = bytes[bytes.length - 1];
              bytes = bytes.subarray(0, bytes.length - 1);
            }
            if (bytes.length < 2) return;

            const sampleCount = bytes.length / 2;
            const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
            const buffer = ctx.createBuffer(1, sampleCount, sampleRate);
            const channel = buffer.getChannelData(0);
            for (let i = 0; i < sampleCount; i += 1) {
              channel[i] = view.getInt16(i * 2, true) / 32768;
            }

            if (!analyser) {
              analyser = startAnalyserMeter(ctx);
            }
            if (!startedPlayback) {
              startedPlayback = true;
              setIsSynthesizing(false);
              setIsSpeaking(true);
              nextStartTime = ctx.currentTime + 0.025;
            } else if (nextStartTime < ctx.currentTime) {
              nextStartTime = ctx.currentTime + 0.01;
            }

            const src = ctx.createBufferSource();
            src.buffer = buffer;
            src.connect(analyser);
            scheduledSourcesRef.current.add(src);
            src.onended = () => {
              scheduledSourcesRef.current.delete(src);
              finishIfDone();
            };
            src.start(nextStartTime);
            nextStartTime += buffer.duration;
          };

          while (true) {
            const {value, done} = await reader.read();
            if (controller.signal.aborted) {
              await reader.cancel().catch(() => undefined);
              if (timedOut && !startedPlayback) {
                throw new DOMException('Studio voice timed out', 'AbortError');
              }
              return;
            }
            if (value && value.byteLength > 0) {
              clearFirstChunkTimer();
              enqueuePcmBytes(value);
            }
            if (done) break;
          }

          clearFirstChunkTimer();
          if (startedPlayback) {
            streamEnded = true;
            finishIfDone();
            return;
          }
        }

        clearFirstChunkTimer();
        if (controller.signal.aborted) {
          if (timedOut) {
            throw new DOMException('Studio voice timed out', 'AbortError');
          }
          return;
        }

        if (streamRes.status !== 404 && !streamRes.ok) {
          throw new Error('Studio voice unavailable, switching to device voice.');
        }

        // Unary fallback only if streaming route is missing (404) or lacked a readable body
        const res = await apiFetch('/api/tts', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({text: cleaned, voice, mood}),
          signal: controller.signal,
        });

        if (res.status === 429) {
          studioCooldownUntilRef.current = Date.now() + 5 * 60 * 1000;
          setIsSynthesizing(false);
          setVoiceNotice('Daily studio voice limit reached — using fast device voice.');
          speakWithDeviceVoice(cleaned);
          return;
        }

        if (!res.ok) {
          throw new Error('Studio voice unavailable, switching to device voice.');
        }

        const data = (await res.json()) as {audioBase64?: string};
        if (!data.audioBase64) {
          throw new Error('Empty audio payload.');
        }

        if (controller.signal.aborted) return;

        const arrayBuf = base64ToArrayBuffer(data.audioBase64);
        const audioBuffer = await ctx.decodeAudioData(arrayBuf.slice(0));

        if (controller.signal.aborted) return;

        const analyser = startAnalyserMeter(ctx);
        const source = ctx.createBufferSource();
        source.buffer = audioBuffer;
        source.connect(analyser);
        sourceRef.current = source;

        setIsSynthesizing(false);
        setIsSpeaking(true);

        source.onended = () => {
          clearAudioMeter();
          setIsSpeaking(false);
          sourceRef.current = null;
        };

        source.start(0);
      } catch (err) {
        if ((err as Error).name === 'AbortError' && !timedOut) return;
        setIsSynthesizing(false);
        setVoiceNotice(
          timedOut ? 'Studio voice slow — switched to device voice.' : 'Using device voice right now.'
        );
        speakWithDeviceVoice(cleaned);
      } finally {
        clearFirstChunkTimer();
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
      }
    },
    [clearAudioMeter, engine, speakWithDeviceVoice, stopSpeaking, voice]
  );

  const stopListening = useCallback(() => {
    manualStopRef.current = true;
    setInterimTranscript('');
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // Ignore stop errors when inactive
      }
    }
    setIsListening(false);
  }, []);

  const startListening = useCallback(() => {
    unlockAudio();
    if (!speechSupported) {
      setVoiceNotice('Microphone dictation is not supported in this browser. Type below anytime.');
      return;
    }

    // Barge-in: halt active speech immediately when user taps mic
    stopSpeaking();
    setVoiceNotice(null);
    manualStopRef.current = false;

    const Ctor =
      (window as unknown as {SpeechRecognition?: SpeechRecognitionCtor}).SpeechRecognition ||
      (window as unknown as {webkitSpeechRecognition?: SpeechRecognitionCtor})
        .webkitSpeechRecognition;
    if (!Ctor) return;

    if (recognitionRef.current) {
      try {
        recognitionRef.current.abort();
      } catch {
        // Ignore
      }
    }

    const recognition = new Ctor();
    recognition.lang = 'en-US';
    recognition.interimResults = true;
    recognition.continuous = handsFreeRef.current;

    recognition.onresult = (event) => {
      let interim = '';
      let finalChunk = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const res = event.results[i];
        const transcript = res[0]?.transcript ?? '';
        if (res.isFinal) {
          finalChunk += transcript;
        } else {
          interim += transcript;
        }
      }

      if (interim) {
        stopSpeaking();
        setInterimTranscript(interim.trim());
      }

      if (finalChunk.trim()) {
        setInterimTranscript('');
        onTranscriptRef.current(finalChunk.trim());
        if (!handsFreeRef.current) {
          manualStopRef.current = true;
          try {
            recognition.stop();
          } catch {
            // Ignore
          }
        }
      }
    };

    recognition.onerror = (event) => {
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        setVoiceNotice('Microphone access was blocked. Enable it in browser settings.');
        manualStopRef.current = true;
        setIsListening(false);
      } else if (event.error !== 'no-speech' && event.error !== 'aborted') {
        setVoiceNotice('Could not hear audio clearly. Try again.');
      }
    };

    recognition.onend = () => {
      if (handsFreeRef.current && !manualStopRef.current) {
        try {
          recognition.start();
          return;
        } catch {
          // Fall through if restart blocked
        }
      }
      setIsListening(false);
      setInterimTranscript('');
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
      setIsListening(true);
    } catch {
      setVoiceNotice('Could not start microphone. Try tapping again.');
      setIsListening(false);
    }
  }, [speechSupported, stopSpeaking]);

  const toggleListening = useCallback(() => {
    if (isListening) {
      stopListening();
    } else {
      startListening();
    }
  }, [isListening, startListening, stopListening]);

  useEffect(() => {
    return () => {
      stopSpeaking();
      manualStopRef.current = true;
      try {
        recognitionRef.current?.abort();
      } catch {
        // Ignore
      }
      if (audioCtxRef.current) {
        audioCtxRef.current.close().catch(() => undefined);
      }
    };
  }, [stopSpeaking]);

  return {
    speechSupported,
    isListening,
    isSpeaking,
    isSynthesizing,
    interimTranscript,
    audioLevel,
    speechShape,
    voiceNotice,
    clearVoiceNotice: () => setVoiceNotice(null),
    speak,
    stopSpeaking,
    unlockAudio,
    startListening,
    stopListening,
    toggleListening,
  };
}
