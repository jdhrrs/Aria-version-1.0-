import {useState} from 'react';
import {Mic, MicOff, Volume2, Square} from 'lucide-react';
import {AvatarMode, Mood, MOOD_STYLES} from '../types';
import type {SpeechShape} from '../hooks/useVoiceEngine';
import {VrmAvatarCanvas} from './VrmAvatarCanvas';
import {PortraitFaceCanvas} from './PortraitFaceCanvas';

interface CompanionStageProps {
  name: string;
  portraitUrl: string;
  avatarMode: AvatarMode;
  mood: Mood;
  audioLevel: number;
  speechShape?: SpeechShape;
  isListening: boolean;
  isSpeaking: boolean;
  isThinking: boolean;
  isSynthesizing: boolean;
  latestReply: string;
  interimTranscript: string;
  vrmObjectUrl: string | null;
  vrmFileName: string | null;
  onSelectVrmFile: (file: File) => void;
  onToggleMode: (mode: AvatarMode) => void;
  onToggleMic: () => void;
  onStopSpeaking: () => void;
  onReplayLast: () => void;
  compactMobile?: boolean;
}

const WAVE_WEIGHTS = [0.35, 0.62, 0.9, 1.0, 0.82, 0.95, 0.68, 0.42, 0.56, 0.3];

export function CompanionStage({
  name,
  portraitUrl,
  avatarMode,
  mood,
  audioLevel,
  speechShape,
  isListening,
  isSpeaking,
  isThinking,
  isSynthesizing,
  latestReply,
  interimTranscript,
  vrmObjectUrl,
  vrmFileName,
  onSelectVrmFile,
  onToggleMode,
  onToggleMic,
  onStopSpeaking,
  onReplayLast,
  compactMobile = false,
}: CompanionStageProps) {
  const [pointerOffset, setPointerOffset] = useState({x: 0, y: 0});
  const [interactionPulse, setInteractionPulse] = useState(0);

  const moodMeta = MOOD_STYLES[mood] ?? MOOD_STYLES.neutral;

  const statusText = isListening
    ? 'Listening'
    : isThinking
      ? 'Thinking'
      : isSynthesizing
        ? 'Preparing voice'
        : isSpeaking
          ? 'Speaking'
          : moodMeta.label;

  const updatePointer = (clientX: number, clientY: number, el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ny = ((clientY - rect.top) / rect.height) * 2 - 1;
    setPointerOffset({x: nx, y: ny});
  };

  return (
    <section
      aria-label={`${name} live visual stage`}
      onPointerDown={(e) => {
        updatePointer(e.clientX, e.clientY, e.currentTarget);
        if (!(e.target as HTMLElement | null)?.closest('button')) {
          setInteractionPulse((p) => p + 1);
        }
      }}
      onPointerMove={(e) => updatePointer(e.clientX, e.clientY, e.currentTarget)}
      onPointerLeave={() => setPointerOffset({x: 0, y: 0})}
      className={`relative flex h-full w-full flex-col justify-end overflow-hidden bg-[#0b0d12] ${
        compactMobile ? 'min-h-[58vh]' : 'min-h-0'
      }`}
    >
      {/* Mood-responsive ambient glow field */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 transition-opacity duration-700"
        style={{
          background: `radial-gradient(62% 52% at 50% 42%, ${moodMeta.glowColor} 0%, rgba(11,13,18,0) 72%)`,
          opacity: isSpeaking ? Math.min(1, 0.72 + audioLevel * 0.45) : 0.65,
        }}
      />

      {/* Visual Media Layer */}
      <div className="absolute inset-0 overflow-hidden">
        {avatarMode === 'vrm' ? (
          <VrmAvatarCanvas
            vrmObjectUrl={vrmObjectUrl}
            vrmFileName={vrmFileName}
            mood={mood}
            audioLevel={audioLevel}
            speechShape={speechShape}
            isSpeaking={isSpeaking}
            onSelectVrmFile={onSelectVrmFile}
          />
        ) : (
          <PortraitFaceCanvas
            portraitUrl={portraitUrl}
            name={name}
            mood={mood}
            audioLevel={audioLevel}
            speechShape={speechShape}
            isListening={isListening}
            isSpeaking={isSpeaking}
            isThinking={isThinking}
            pointerOffset={pointerOffset}
            interactionPulse={interactionPulse}
          />
        )}
      </div>

      {/* Measured contrast scrim for crisp subtitle legibility */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-[44%] bg-gradient-to-t from-[#0b0d12] via-[#0b0d12]/70 to-transparent"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-20 bg-gradient-to-b from-[#0b0d12]/65 to-transparent"
      />

      {/* Mode toggle positioned quietly top-left inside the stage */}
      <div className="absolute left-4 top-4 z-20 flex items-center gap-1 rounded-lg border border-white/10 bg-[#12151d]/75 p-1 backdrop-blur-md">
        <button
          type="button"
          onClick={() => onToggleMode('portrait')}
          className={`min-h-[34px] rounded-md px-3 text-xs font-medium transition whitespace-nowrap shrink-0 ${
            avatarMode === 'portrait'
              ? 'bg-[#f3f1ec] text-[#0b0d12]'
              : 'text-[#b6bcc9] hover:text-[#f3f1ec]'
          }`}
        >
          Portrait
        </button>
        <button
          type="button"
          onClick={() => onToggleMode('vrm')}
          className={`min-h-[34px] rounded-md px-3 text-xs font-medium transition whitespace-nowrap shrink-0 ${
            avatarMode === 'vrm'
              ? 'bg-[#f3f1ec] text-[#0b0d12]'
              : 'text-[#b6bcc9] hover:text-[#f3f1ec]'
          }`}
        >
          3D VRM
        </button>
      </div>

      {/* Bottom stage identity, live caption, voice waveform, and touch controls */}
      <div className="relative z-10 flex flex-col gap-3 px-5 pb-5 sm:px-7 sm:pb-7">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="font-display text-3xl font-medium tracking-tight text-[#f3f1ec] sm:text-4xl">
              {name}
            </h1>
            <div className="mt-1 flex items-center gap-2 text-xs tracking-wide text-[#c3c8d4]">
              <span>{statusText}</span>
              <span aria-hidden="true">·</span>
              <span>On-device memory</span>
            </div>
          </div>

          {/* Live organic voice waveform */}
          <div
            aria-hidden="true"
            className={`flex h-9 items-center gap-[3px] transition-opacity duration-300 ${
              isSpeaking || isListening ? 'opacity-100' : 'opacity-30'
            }`}
          >
            {WAVE_WEIGHTS.map((weight, idx) => {
              const dynamic = isSpeaking
                ? 0.2 + audioLevel * weight * 0.95
                : isListening
                  ? 0.28 + Math.sin(idx * 0.8) * 0.2
                  : 0.16;
              return (
                <span
                  key={idx}
                  className="w-[3px] rounded-full transition-transform duration-100"
                  style={{
                    height: '28px',
                    backgroundColor: isListening ? '#f3f1ec' : '#e2a66e',
                    transform: `scaleY(${Math.max(0.14, Math.min(1, dynamic))})`,
                  }}
                />
              );
            })}
          </div>
        </div>

        {/* Live caption / interim transcript */}
        <p className="max-w-2xl text-[15px] leading-relaxed text-[#ece9e1] line-clamp-3">
          {interimTranscript
            ? `“${interimTranscript}”`
            : latestReply || `Tap the mic or write a message to start talking with ${name}.`}
        </p>

        {/* Stage voice controls */}
        <div className="flex items-center gap-2.5 pt-1">
          <button
            type="button"
            onClick={onToggleMic}
            className={`inline-flex min-h-[46px] items-center justify-center gap-2 rounded-xl px-5 text-sm font-semibold transition active:scale-[0.98] whitespace-nowrap shrink-0 ${
              isListening
                ? 'bg-[#f3f1ec] text-[#0b0d12]'
                : 'bg-[#e2a66e] text-[#14100b] hover:bg-[#eab582]'
            }`}
          >
            {isListening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            {isListening ? 'Stop listening' : 'Speak'}
          </button>

          {isSpeaking || isSynthesizing ? (
            <button
              type="button"
              onClick={onStopSpeaking}
              className="inline-flex min-h-[46px] items-center justify-center gap-2 rounded-xl border border-white/15 bg-[#12151d]/80 px-4 text-sm font-medium text-[#f3f1ec] backdrop-blur-md transition hover:border-white/30 whitespace-nowrap shrink-0"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
              Stop
            </button>
          ) : (
            latestReply && (
              <button
                type="button"
                onClick={onReplayLast}
                aria-label="Replay last reply"
                className="inline-flex min-h-[46px] min-w-[46px] items-center justify-center rounded-xl border border-white/12 bg-[#12151d]/75 px-3.5 text-sm font-medium text-[#d7dae2] backdrop-blur-md transition hover:border-[#e2a66e]/40 hover:text-[#e2a66e] whitespace-nowrap shrink-0"
              >
                <Volume2 className="h-4 w-4" />
              </button>
            )
          )}
        </div>
      </div>
    </section>
  );
}
