import {FormEvent, useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  Image as ImageIcon,
  Mic,
  Music,
  Palette,
  Play,
  RefreshCw,
  Repeat,
  Square,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  GeneratedArtwork,
  GeneratedMusicTrack,
  LocalGeneratedSong,
  LocalMusicConfig,
  LocalMusicEngine,
  VocalStyleMode,
  VoiceId,
} from '../types';
import {
  DEFAULT_LOCAL_MUSIC_CONFIG,
  LocalMusicHealthResult,
  generateLocalGpuSong,
  testLocalMusicConnection,
} from '../utils/localMusicClient';
import {
  PlaybackController,
  TrackMuteState,
  decodeVocalBlob,
  renderSongToWavBlob,
  startSongPlayback,
} from '../utils/musicEngine';
import {apiFetch} from '../lib/apiClient';
import {readScopedJson, writeScopedJson} from '../lib/storageVault';
import {processVocalForMode} from '../utils/vocalSynth';

const ART_STYLES = [
  'Digital Painting',
  'Neon Synthwave',
  'Watercolor',
  'Minimal Poster',
  'Geometric Abstract',
  'Pixel Art',
  'Architectural Blueprint',
  'Vintage Emblem',
] as const;

const ASPECT_RATIOS: Array<{id: '1:1' | '4:3' | '3:4'; label: string}> = [
  {id: '1:1', label: 'Square 1:1'},
  {id: '4:3', label: 'Wide 4:3'},
  {id: '3:4', label: 'Tall 3:4'},
];

const MUSIC_GENRES = [
  'Lo-Fi Chill',
  'Synthwave',
  'Hip-Hop Beat',
  'Ambient Space',
  'Acoustic Indie',
  '8-Bit Chiptune',
  'Piano Ballad',
  'Funk Groove',
] as const;

const VOCAL_OPTIONS: Array<{id: VoiceId; label: string; vibe: string}> = [
  {id: 'Kore', label: 'Kore', vibe: 'Warm female'},
  {id: 'Zephyr', label: 'Zephyr', vibe: 'Airy female'},
  {id: 'Puck', label: 'Puck', vibe: 'Bright pop'},
  {id: 'Charon', label: 'Charon', vibe: 'Deep smooth'},
  {id: 'Fenrir', label: 'Fenrir', vibe: 'Bold gritty'},
];

const SINGING_MODES: Array<{id: VocalStyleMode; label: string; hint: string}> = [
  {id: 'natural', label: 'Natural', hint: 'Clean studio voice'},
  {id: 'vocoder', label: 'Vocoder FX', hint: 'Optional robotic synth'},
  {id: 'autotune', label: 'Pitch Shift FX', hint: 'Experimental synth'},
  {id: 'harmony', label: 'Choir FX', hint: 'Experimental stack'},
];

const MAX_LYRICS_CHARS = 20000;

const GPU_DURATION_OPTIONS = [30, 60, 90, 120] as const;

const ACESTEP_COMMANDS = [
  {
    id: 'uv',
    label: '1. Install uv (one time, PowerShell)',
    command: 'powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"',
  },
  {
    id: 'clone',
    label: '2. Clone & install ACE-Step 1.5 (NVIDIA GPU 6GB+ recommended)',
    command: 'git clone https://github.com/ACE-Step/ACE-Step-1.5.git && cd ACE-Step-1.5 && uv sync',
  },
  {
    id: 'start',
    label: '3. Start the REST API server (port 8001)',
    command: 'start_api_server.bat',
  },
  {
    id: 'tunnel',
    label: '4. Optional: HTTPS tunnel for hosted Aria & phone access',
    command: 'cloudflared tunnel --url http://localhost:8001',
  },
] as const;

function loadLocalMusicConfig(profileId: string): LocalMusicConfig {
  try {
    const parsed = readScopedJson<Partial<LocalMusicConfig>>(
      profileId,
      'studio_local_music',
      DEFAULT_LOCAL_MUSIC_CONFIG
    );
    const engine: LocalMusicEngine =
      parsed.engine === 'acestep' || parsed.engine === 'custom' || parsed.engine === 'synth'
        ? parsed.engine
        : 'synth';
    const endpointUrl =
      typeof parsed.endpointUrl === 'string' && parsed.endpointUrl.trim()
        ? parsed.endpointUrl.trim()
        : DEFAULT_LOCAL_MUSIC_CONFIG.endpointUrl;
    const durationSeconds =
      typeof parsed.durationSeconds === 'number' && Number.isFinite(parsed.durationSeconds)
        ? Math.max(15, Math.min(240, Math.round(parsed.durationSeconds)))
        : 60;
    return {engine, endpointUrl, durationSeconds};
  } catch {
    return DEFAULT_LOCAL_MUSIC_CONFIG;
  }
}

function svgToDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function safeFileName(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'aria-creation'
  );
}

interface StudioPanelProps {
  companionName: string;
  profileId?: string;
}

export function StudioPanel({companionName, profileId = 'default'}: StudioPanelProps) {
  const [tab, setTab] = useState<'art' | 'music'>('music');

  // Art Studio state
  const [artPrompt, setArtPrompt] = useState('');
  const [artStyle, setArtStyle] = useState<string>(ART_STYLES[0]);
  const [aspectRatio, setAspectRatio] = useState<'1:1' | '4:3' | '3:4'>('1:1');
  const [generatingArt, setGeneratingArt] = useState(false);
  const [artError, setArtError] = useState<string | null>(null);
  const [artworks, setArtworks] = useState<GeneratedArtwork[]>(() =>
    readScopedJson<GeneratedArtwork[]>(profileId, 'studio_artworks', [])
  );
  const [selectedArtId, setSelectedArtId] = useState<string | null>(null);

  // Music Studio state
  const [musicPrompt, setMusicPrompt] = useState('');
  const [customLyrics, setCustomLyrics] = useState('');
  const [musicGenre, setMusicGenre] = useState<string>(MUSIC_GENRES[0]);
  const [includeVocals, setIncludeVocals] = useState(true);
  const [vocalVoice, setVocalVoice] = useState<VoiceId>('Kore');
  const [vocalMode, setVocalMode] = useState<VocalStyleMode>('natural');
  const [composeStage, setComposeStage] = useState<'idle' | 'beat' | 'vocals' | 'tuning'>('idle');
  const [musicError, setMusicError] = useState<string | null>(null);
  const [tracks, setTracks] = useState<GeneratedMusicTrack[]>(() =>
    readScopedJson<GeneratedMusicTrack[]>(profileId, 'studio_tracks', [])
  );
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [activeStep, setActiveStep] = useState(-1);
  const [loop, setLoop] = useState(true);
  const [bpm, setBpm] = useState(90);
  const [vocalLevel, setVocalLevel] = useState(1.0);
  const [muted, setMuted] = useState<TrackMuteState>({
    vocals: false,
    drums: false,
    bass: false,
    chords: false,
    melody: false,
  });
  const [exportingWav, setExportingWav] = useState(false);
  const [vocalCacheVersion, setVocalCacheVersion] = useState(0);

  // Local GPU Music Engine state (ACE-Step 1.5 / DiffRhythm / YuE)
  const [localMusicConfig, setLocalMusicConfig] = useState<LocalMusicConfig>(() =>
    loadLocalMusicConfig(profileId)
  );
  const [testingGpu, setTestingGpu] = useState(false);
  const [gpuHealth, setGpuHealth] = useState<LocalMusicHealthResult | null>(null);
  const [gpuProgressText, setGpuProgressText] = useState<string | null>(null);
  const [showGpuSetup, setShowGpuSetup] = useState(false);
  const [copiedCmdId, setCopiedCmdId] = useState<string | null>(null);
  const [localSongs, setLocalSongs] = useState<LocalGeneratedSong[]>([]);
  const [selectedLocalSongId, setSelectedLocalSongId] = useState<string | null>(null);

  const vocalBuffersRef = useRef<Map<string, AudioBuffer>>(new Map());
  const processedVocalCacheRef = useRef<Map<string, AudioBuffer>>(new Map());
  const localSongUrlsRef = useRef<Set<string>>(new Set());
  const playerRef = useRef<PlaybackController | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rafRef = useRef<number | null>(null);

  const composing = composeStage !== 'idle' || gpuProgressText !== null;
  const isLocalGpuMode = localMusicConfig.engine !== 'synth';
  const activeLocalSong = useMemo(
    () => localSongs.find((s) => s.id === selectedLocalSongId) ?? localSongs[0] ?? null,
    [localSongs, selectedLocalSongId]
  );

  const activeArt = useMemo(
    () => artworks.find((a) => a.id === selectedArtId) ?? artworks[0] ?? null,
    [artworks, selectedArtId]
  );

  const activeTrack = useMemo(
    () => tracks.find((t) => t.id === selectedTrackId) ?? tracks[0] ?? null,
    [tracks, selectedTrackId]
  );

  const activeVocalBuffer = useMemo(() => {
    if (!activeTrack) return null;
    void vocalCacheVersion;
    return vocalBuffersRef.current.get(activeTrack.id) ?? null;
  }, [activeTrack, vocalCacheVersion]);

  const skipInitialArtPersistRef = useRef(true);
  const skipInitialTrackPersistRef = useRef(true);
  const skipInitialMusicConfigPersistRef = useRef(true);

  useEffect(() => {
    if (skipInitialArtPersistRef.current) {
      skipInitialArtPersistRef.current = false;
      return;
    }
    writeScopedJson(profileId, 'studio_artworks', artworks);
  }, [artworks, profileId]);

  useEffect(() => {
    if (skipInitialTrackPersistRef.current) {
      skipInitialTrackPersistRef.current = false;
      return;
    }
    writeScopedJson(profileId, 'studio_tracks', tracks);
  }, [tracks, profileId]);

  useEffect(() => {
    if (skipInitialMusicConfigPersistRef.current) {
      skipInitialMusicConfigPersistRef.current = false;
      return;
    }
    writeScopedJson(profileId, 'studio_local_music', localMusicConfig);
  }, [localMusicConfig, profileId]);

  useEffect(() => {
    if (activeTrack) {
      setBpm(activeTrack.bpm);
    }
  }, [activeTrack?.id]);

  const stopPlayback = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (playerRef.current) {
      playerRef.current.stop();
      playerRef.current = null;
    }
    setIsPlaying(false);
    setActiveStep(-1);
  }, []);

  useEffect(() => {
    const urls = localSongUrlsRef.current;
    return () => {
      stopPlayback();
      for (const u of urls) {
        URL.revokeObjectURL(u);
      }
      urls.clear();
    };
  }, [stopPlayback]);

  useEffect(() => {
    playerRef.current?.setMuted(muted);
  }, [muted]);

  useEffect(() => {
    playerRef.current?.setBpm(bpm);
  }, [bpm]);

  useEffect(() => {
    playerRef.current?.setVocalLevel(vocalLevel);
  }, [vocalLevel]);

  const drawVisualizer = useCallback(() => {
    const canvas = canvasRef.current;
    const ctrl = playerRef.current;
    if (!canvas || !ctrl) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const bufferLength = ctrl.analyser.frequencyBinCount;
    const data = new Uint8Array(bufferLength);

    const frame = () => {
      if (!playerRef.current) return;
      ctrl.analyser.getByteFrequencyData(data);
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      const bars = Math.min(48, bufferLength);
      const barWidth = w / bars;
      for (let i = 0; i < bars; i += 1) {
        const v = data[i] / 255;
        const barH = Math.max(4, v * (h - 6));
        const x = i * barWidth + 1;
        const y = h - barH;
        const grad = ctx.createLinearGradient(0, y, 0, h);
        grad.addColorStop(0, '#f8d3a8');
        grad.addColorStop(0.55, '#e2a66e');
        grad.addColorStop(1, '#9d5d28');
        ctx.fillStyle = grad;
        ctx.fillRect(x, y, Math.max(2, barWidth - 2.5), barH);
      }

      rafRef.current = requestAnimationFrame(frame);
    };

    rafRef.current = requestAnimationFrame(frame);
  }, []);

  const fetchAndCacheVocals = useCallback(
    async (track: GeneratedMusicTrack, voice: VoiceId): Promise<AudioBuffer | null> => {
      if (!track.lyrics.trim()) return null;
      const res = await apiFetch('/api/studio/vocals', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          lyrics: track.lyrics,
          voice,
          genre: track.genre,
          mood: track.mood,
          bpm: track.bpm,
        }),
      });
      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as {error?: string};
        throw new Error(errData.error || 'Could not record studio vocals right now.');
      }
      const blob = await res.blob();
      const buffer = await decodeVocalBlob(blob);
      vocalBuffersRef.current.set(track.id, buffer);
      // Clear stale processed variants for this track after re-recording
      for (const k of Array.from(processedVocalCacheRef.current.keys())) {
        if (k.startsWith(`${track.id}:`)) processedVocalCacheRef.current.delete(k);
      }
      setVocalCacheVersion((v) => v + 1);
      return buffer;
    },
    []
  );

  const getProcessedVocal = useCallback(
    async (
      track: GeneratedMusicTrack,
      rawBuf: AudioBuffer | null,
      targetBpm: number,
      mode: VocalStyleMode
    ): Promise<AudioBuffer | null> => {
      if (!rawBuf) return null;
      if (mode === 'natural') return rawBuf;
      const key = `${track.id}:${mode}:${targetBpm}`;
      const cached = processedVocalCacheRef.current.get(key);
      if (cached) return cached;
      const tuned = await processVocalForMode(rawBuf, track, targetBpm, mode);
      processedVocalCacheRef.current.set(key, tuned);
      return tuned;
    },
    []
  );

  const handleTogglePlay = useCallback(async () => {
    if (!activeTrack) return;
    if (isPlaying) {
      stopPlayback();
      return;
    }
    stopPlayback();
    setMusicError(null);

    let rawVocalBuf = vocalBuffersRef.current.get(activeTrack.id) ?? null;
    if (!rawVocalBuf && activeTrack.lyrics.trim() && activeTrack.hasVocals !== false && !muted.vocals) {
      setComposeStage('vocals');
      try {
        rawVocalBuf = await fetchAndCacheVocals(activeTrack, activeTrack.vocalVoice || vocalVoice);
      } catch (err) {
        setMusicError(
          err instanceof Error
            ? `${err.message} Playing instrumental track.`
            : 'Playing instrumental track.'
        );
      } finally {
        setComposeStage('idle');
      }
    }

    let finalVocalBuf = rawVocalBuf;
    const modeToUse = activeTrack.vocalMode || 'natural';
    if (rawVocalBuf && modeToUse !== 'natural' && !muted.vocals) {
      setComposeStage('tuning');
      try {
        finalVocalBuf = await getProcessedVocal(activeTrack, rawVocalBuf, bpm, modeToUse);
      } finally {
        setComposeStage('idle');
      }
    }

    const ctrl = startSongPlayback(activeTrack, {
      initialBpm: bpm,
      muted,
      loop,
      vocalBuffer: finalVocalBuf,
      vocalLevel,
      onStep: (step) => setActiveStep(step),
      onEnd: () => stopPlayback(),
    });
    playerRef.current = ctrl;
    setIsPlaying(true);
    drawVisualizer();
  }, [
    activeTrack,
    bpm,
    drawVisualizer,
    fetchAndCacheVocals,
    getProcessedVocal,
    isPlaying,
    loop,
    muted,
    stopPlayback,
    vocalLevel,
    vocalMode,
    vocalVoice,
  ]);

  const handleRegenerateVocals = useCallback(async () => {
    if (!activeTrack || !activeTrack.lyrics.trim() || composing) return;
    stopPlayback();
    setComposeStage('vocals');
    setMusicError(null);
    try {
      const rawBuf = await fetchAndCacheVocals(activeTrack, vocalVoice);
      setTracks((prev) =>
        prev.map((t) =>
          t.id === activeTrack.id ? {...t, vocalVoice, vocalMode, hasVocals: true} : t
        )
      );
      if (rawBuf) {
        setComposeStage('tuning');
        const processed = await getProcessedVocal(activeTrack, rawBuf, bpm, vocalMode);
        const ctrl = startSongPlayback(activeTrack, {
          initialBpm: bpm,
          muted: {...muted, vocals: false},
          loop,
          vocalBuffer: processed,
          vocalLevel,
          onStep: (step) => setActiveStep(step),
          onEnd: () => stopPlayback(),
        });
        setMuted((prev) => ({...prev, vocals: false}));
        playerRef.current = ctrl;
        setIsPlaying(true);
        drawVisualizer();
      }
    } catch (err) {
      setMusicError(err instanceof Error ? err.message : 'Could not record vocals.');
    } finally {
      setComposeStage('idle');
    }
  }, [
    activeTrack,
    bpm,
    composing,
    drawVisualizer,
    fetchAndCacheVocals,
    loop,
    muted,
    stopPlayback,
    vocalLevel,
    vocalVoice,
  ]);

  const handleGenerateArt = async (e: FormEvent) => {
    e.preventDefault();
    const prompt = artPrompt.trim();
    if (!prompt || generatingArt) return;
    setGeneratingArt(true);
    setArtError(null);
    try {
      const res = await apiFetch('/api/studio/art', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({prompt, style: artStyle, aspectRatio}),
      });
      const data = (await res.json()) as Partial<GeneratedArtwork> & {error?: string};
      if (!res.ok || !data.svg) {
        throw new Error(data.error || 'Could not generate artwork right now.');
      }
      const next: GeneratedArtwork = {
        id: `art-${Date.now()}`,
        title: data.title || prompt.slice(0, 48),
        prompt,
        description: data.description || '',
        style: data.style || artStyle,
        aspectRatio: data.aspectRatio || aspectRatio,
        palette: Array.isArray(data.palette) ? data.palette : [],
        svg: data.svg,
        createdAt: Date.now(),
      };
      setArtworks((prev) => [next, ...prev].slice(0, 12));
      setSelectedArtId(next.id);
    } catch (err) {
      setArtError(err instanceof Error ? err.message : 'Art generation failed.');
    } finally {
      setGeneratingArt(false);
    }
  };

  const handleDownloadSvg = (art: GeneratedArtwork) => {
    const blob = new Blob([art.svg], {type: 'image/svg+xml;charset=utf-8'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeFileName(art.title)}.svg`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleDownloadPng = (art: GeneratedArtwork) => {
    const dims =
      art.aspectRatio === '4:3'
        ? {w: 1200, h: 900}
        : art.aspectRatio === '3:4'
          ? {w: 900, h: 1200}
          : {w: 1080, h: 1080};
    const img = new window.Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = dims.w;
      canvas.height = dims.h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, dims.w, dims.h);
      const pngUrl = canvas.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = pngUrl;
      a.download = `${safeFileName(art.title)}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
    };
    img.src = svgToDataUrl(art.svg);
  };

  const handleSelectEngine = (engine: LocalMusicEngine) => {
    setGpuHealth(null);
    setMusicError(null);
    setLocalMusicConfig((prev) => {
      const nextUrl =
        engine === 'acestep' && prev.endpointUrl.includes(':8002')
          ? 'http://localhost:8001'
          : engine === 'custom' && prev.endpointUrl === 'http://localhost:8001'
            ? 'http://localhost:8002/generate'
            : prev.endpointUrl;
      return {...prev, engine, endpointUrl: nextUrl};
    });
    if (engine !== 'synth') {
      setShowGpuSetup(true);
    }
  };

  const handleTestGpuConnection = async () => {
    setTestingGpu(true);
    setGpuHealth(null);
    try {
      const result = await testLocalMusicConnection(localMusicConfig);
      setGpuHealth(result);
    } finally {
      setTestingGpu(false);
    }
  };

  const handleCopyCommand = async (id: string, cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCmdId(id);
      window.setTimeout(() => setCopiedCmdId((cur) => (cur === id ? null : cur)), 1800);
    } catch {
      // Clipboard may be restricted in some browsers
    }
  };

  const handleComposeMusic = async (e: FormEvent) => {
    e.preventDefault();
    const prompt = musicPrompt.trim();
    if (!prompt || composing) return;
    stopPlayback();
    setMusicError(null);

    // Local GPU Song Engine path (ACE-Step 1.5 / DiffRhythm / YuE)
    if (localMusicConfig.engine !== 'synth') {
      const gpuEngine = localMusicConfig.engine;
      let lyricsToUse = includeVocals ? customLyrics.trim().slice(0, MAX_LYRICS_CHARS) : '';
      let songTitle = prompt.slice(0, 48);
      try {
        if (includeVocals && !lyricsToUse) {
          setGpuProgressText('Writing radio lyrics…');
          const lyricsRes = await apiFetch('/api/studio/music', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({prompt, genre: musicGenre, includeVocals: true}),
          });
          if (lyricsRes.ok) {
            const lyricData = (await lyricsRes.json()) as Partial<GeneratedMusicTrack>;
            if (typeof lyricData.lyrics === 'string' && lyricData.lyrics.trim()) {
              lyricsToUse = lyricData.lyrics.trim();
            }
            if (typeof lyricData.title === 'string' && lyricData.title.trim()) {
              songTitle = lyricData.title.trim();
            }
          }
        }

        const caption = `${musicGenre}. ${prompt}`;
        const result = await generateLocalGpuSong(localMusicConfig, {
          prompt: caption,
          lyrics: includeVocals ? lyricsToUse : '[Instrumental]',
          onProgress: (stage) => setGpuProgressText(stage),
        });

        const audioUrl = URL.createObjectURL(result.blob);
        localSongUrlsRef.current.add(audioUrl);
        const created: LocalGeneratedSong = {
          id: `gpu-song-${Date.now()}`,
          title: songTitle,
          prompt,
          genre: musicGenre,
          lyrics: includeVocals ? lyricsToUse : '',
          engine: gpuEngine,
          durationSeconds: result.durationSeconds,
          mimeType: result.mimeType,
          audioUrl,
          createdAt: Date.now(),
        };
        setLocalSongs((prev) => [created, ...prev].slice(0, 12));
        setSelectedLocalSongId(created.id);
      } catch (err) {
        setMusicError(
          err instanceof Error
            ? err.message
            : 'Could not generate a song on your local GPU server.'
        );
      } finally {
        setGpuProgressText(null);
      }
      return;
    }

    setComposeStage('beat');
    try {
      const res = await apiFetch('/api/studio/music', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          prompt,
          genre: musicGenre,
          includeVocals,
          customLyrics: includeVocals ? customLyrics.trim().slice(0, MAX_LYRICS_CHARS) : '',
        }),
      });
      const data = (await res.json()) as Partial<GeneratedMusicTrack> & {error?: string};
      if (!res.ok || !data.chords || !data.drums) {
        throw new Error(data.error || 'Could not compose track right now.');
      }
      const next: GeneratedMusicTrack = {
        id: `track-${Date.now()}`,
        title: data.title || prompt.slice(0, 48),
        prompt,
        genre: data.genre || musicGenre,
        mood: data.mood || 'Expressive',
        musicalKey: data.musicalKey || 'C minor',
        bpm: Number(data.bpm) || 90,
        synth: data.synth || 'lofi',
        lyrics: data.lyrics || '',
        vocalVoice,
        vocalMode,
        hasVocals: includeVocals && Boolean(data.lyrics?.trim()),
        chords: data.chords,
        bass: Array.isArray(data.bass) ? data.bass : [],
        melody: Array.isArray(data.melody) ? data.melody : [],
        drums: data.drums,
        createdAt: Date.now(),
      };
      setTracks((prev) => [next, ...prev].slice(0, 12));
      setSelectedTrackId(next.id);
      setBpm(next.bpm);

      let finalVocalBuf: AudioBuffer | null = null;
      if (includeVocals && next.lyrics.trim()) {
        setComposeStage('vocals');
        try {
          const rawBuf = await fetchAndCacheVocals(next, vocalVoice);
          if (rawBuf && vocalMode !== 'natural') {
            setComposeStage('tuning');
            finalVocalBuf = await getProcessedVocal(next, rawBuf, next.bpm, vocalMode);
          } else {
            finalVocalBuf = rawBuf;
          }
        } catch (err) {
          setMusicError(
            err instanceof Error
              ? `${err.message} Beat is ready to play.`
              : 'Vocals could not be recorded right now; beat is ready to play.'
          );
        }
      }

      // Auto-play the finished mastered track right away!
      const ctrl = startSongPlayback(next, {
        initialBpm: next.bpm,
        muted,
        loop,
        vocalBuffer: finalVocalBuf,
        vocalLevel,
        onStep: (step) => setActiveStep(step),
        onEnd: () => stopPlayback(),
      });
      playerRef.current = ctrl;
      setIsPlaying(true);
      drawVisualizer();
    } catch (err) {
      setMusicError(err instanceof Error ? err.message : 'Music composition failed.');
    } finally {
      setComposeStage('idle');
    }
  };

  const handleExportWav = async () => {
    if (!activeTrack || exportingWav) return;
    setExportingWav(true);
    try {
      let rawVocalBuf = vocalBuffersRef.current.get(activeTrack.id) ?? null;
      if (!rawVocalBuf && activeTrack.lyrics.trim() && activeTrack.hasVocals !== false && !muted.vocals) {
        try {
          rawVocalBuf = await fetchAndCacheVocals(activeTrack, activeTrack.vocalVoice || vocalVoice);
        } catch {
          // Export instrumental if vocals fail
        }
      }
      const modeToUse = activeTrack.vocalMode || vocalMode;
      const vocalBuf =
        rawVocalBuf && !muted.vocals
          ? await getProcessedVocal(activeTrack, rawVocalBuf, bpm, modeToUse)
          : null;
      const blob = await renderSongToWavBlob(activeTrack, bpm, muted, vocalBuf, vocalLevel);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${safeFileName(activeTrack.title)}.wav`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } finally {
      setExportingWav(false);
    }
  };

  const toggleMute = (key: keyof TrackMuteState) => {
    setMuted((prev) => ({...prev, [key]: !prev[key]}));
  };

  return (
    <div className="flex h-full flex-col bg-[#0e1118]">
      {/* Studio Sub-Navigation */}
      <nav
        aria-label="Creative Studio mode"
        className="grid shrink-0 grid-cols-2 gap-1.5 border-b border-white/[0.08] bg-[#0b0e14] px-3 py-2"
      >
        <button
          type="button"
          onClick={() => setTab('music')}
          className={`flex min-h-[38px] items-center justify-center gap-2 rounded-lg text-xs font-semibold transition ${
            tab === 'music'
              ? 'bg-[#e2a66e] text-[#14100b]'
              : 'text-[#9da3b0] hover:bg-white/5 hover:text-[#f3f1ec]'
          }`}
        >
          <Music className="h-3.5 w-3.5" />
          <span>Music Studio</span>
        </button>
        <button
          type="button"
          onClick={() => setTab('art')}
          className={`flex min-h-[38px] items-center justify-center gap-2 rounded-lg text-xs font-semibold transition ${
            tab === 'art'
              ? 'bg-[#e2a66e] text-[#14100b]'
              : 'text-[#9da3b0] hover:bg-white/5 hover:text-[#f3f1ec]'
          }`}
        >
          <Palette className="h-3.5 w-3.5" />
          <span>Art & Pictures</span>
        </button>
      </nav>

      <div className="quiet-scroll flex-1 overflow-y-auto px-5 py-6 pb-24 lg:pb-8">
        {tab === 'art' && (
          <div className="space-y-6">
            <div>
              <h2 className="font-display text-xl font-medium tracking-tight text-[#f3f1ec]">
                Art & Illustration Studio
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-[#9da3b0]">
                Describe any scene, logo, poster, or concept and {companionName} will illustrate it
                as crisp layered vector art you can download as PNG or SVG.
              </p>
            </div>

            <form onSubmit={handleGenerateArt} className="space-y-3 rounded-2xl border border-white/[0.08] bg-[#141822] p-4">
              <textarea
                rows={2}
                value={artPrompt}
                onChange={(e) => setArtPrompt(e.target.value)}
                placeholder="e.g. A glowing cabin under the northern lights with pine trees and a calm lake…"
                className="w-full resize-none rounded-xl border border-white/10 bg-[#0f1219] px-3.5 py-2.5 text-sm text-[#f3f1ec] placeholder-[#7f8694] outline-none focus:border-[#e2a66e]/60"
              />

              <div className="flex flex-wrap gap-1.5">
                {ART_STYLES.map((style) => (
                  <button
                    key={style}
                    type="button"
                    onClick={() => setArtStyle(style)}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                      artStyle === style
                        ? 'bg-[#e2a66e] text-[#14100b]'
                        : 'border border-white/[0.08] bg-[#0f1219] text-[#9da3b0] hover:text-[#f3f1ec]'
                    }`}
                  >
                    {style}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex gap-1.5">
                  {ASPECT_RATIOS.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => setAspectRatio(r.id)}
                      className={`rounded-lg px-2.5 py-1 text-[11px] transition ${
                        aspectRatio === r.id
                          ? 'bg-white/15 font-medium text-[#f3f1ec]'
                          : 'text-[#8d93a1] hover:text-[#f3f1ec]'
                      }`}
                    >
                      {r.label}
                    </button>
                  ))}
                </div>

                <button
                  type="submit"
                  disabled={generatingArt || !artPrompt.trim()}
                  className="inline-flex min-h-[38px] items-center gap-2 rounded-xl bg-[#e2a66e] px-4 text-xs font-semibold text-[#14100b] transition hover:bg-[#eab582] disabled:opacity-50"
                >
                  {generatingArt ? (
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <ImageIcon className="h-3.5 w-3.5" />
                  )}
                  {generatingArt ? 'Creating Art…' : 'Create Artwork'}
                </button>
              </div>
            </form>

            {artError && (
              <div className="rounded-xl border border-rose-500/30 bg-rose-950/20 px-4 py-3 text-xs text-rose-300">
                {artError}
              </div>
            )}

            {activeArt ? (
              <div className="space-y-3 rounded-2xl border border-white/[0.08] bg-[#141822] p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-[#f3f1ec]">{activeArt.title}</h3>
                    {activeArt.description && (
                      <p className="mt-0.5 text-xs text-[#9da3b0]">{activeArt.description}</p>
                    )}
                  </div>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleDownloadPng(activeArt)}
                      className="inline-flex min-h-[30px] items-center gap-1 rounded-lg bg-[#e2a66e] px-2.5 text-[11px] font-semibold text-[#14100b] hover:bg-[#eab582]"
                    >
                      <Download className="h-3 w-3" />
                      PNG
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDownloadSvg(activeArt)}
                      className="inline-flex min-h-[30px] items-center gap-1 rounded-lg border border-white/10 bg-white/[0.05] px-2.5 text-[11px] text-[#f3f1ec] hover:bg-white/10"
                    >
                      SVG
                    </button>
                  </div>
                </div>

                <div className="overflow-hidden rounded-xl border border-white/[0.06] bg-[#0b0e14] p-2">
                  <img
                    src={svgToDataUrl(activeArt.svg)}
                    alt={activeArt.title}
                    className="mx-auto max-h-[420px] w-auto rounded-lg object-contain"
                  />
                </div>

                {activeArt.palette.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[11px] text-[#8d93a1]">Palette:</span>
                    {activeArt.palette.map((hex) => (
                      <span
                        key={hex}
                        className="inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-[#0f1219] px-2 py-0.5 font-mono text-[10px] text-[#d8dce5]"
                      >
                        <span
                          className="h-2.5 w-2.5 rounded-full border border-white/20"
                          style={{backgroundColor: hex}}
                        />
                        {hex}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="rounded-2xl border border-white/[0.06] bg-[#12151d] p-8 text-center">
                <Palette className="mx-auto h-8 w-8 text-[#e2a66e]/70" />
                <div className="mt-2 text-sm font-semibold text-[#f3f1ec]">Your gallery is empty</div>
                <p className="mt-1 text-xs text-[#8d93a1]">
                  Pick a style and describe anything above to generate your first piece.
                </p>
              </div>
            )}

            {artworks.length > 1 && (
              <div className="space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[#8d93a1]">
                  Saved Gallery ({artworks.length})
                </h3>
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                  {artworks.map((art) => (
                    <div
                      key={art.id}
                      className={`group relative overflow-hidden rounded-xl border bg-[#0f1219] transition ${
                        activeArt?.id === art.id
                          ? 'border-[#e2a66e]'
                          : 'border-white/[0.08] hover:border-white/25'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedArtId(art.id)}
                        className="block w-full"
                      >
                        <img
                          src={svgToDataUrl(art.svg)}
                          alt={art.title}
                          className="aspect-square w-full object-cover"
                        />
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete ${art.title}`}
                        onClick={() => {
                          setArtworks((prev) => prev.filter((item) => item.id !== art.id));
                          if (selectedArtId === art.id) setSelectedArtId(null);
                        }}
                        className="absolute right-1.5 top-1.5 rounded-md bg-black/70 p-1 text-[#d8dce5] opacity-0 transition hover:text-rose-300 group-hover:opacity-100"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <p className="text-[11px] leading-relaxed text-[#7f8694]">
              Free-tier mode: creates handcrafted vector/SVG illustrations you can export as crisp
              PNG or SVG files without requiring a paid image API key.
            </p>
          </div>
        )}

        {tab === 'music' && (
          <div className="space-y-6">
            <div>
              <h2 className="font-display text-xl font-medium tracking-tight text-[#f3f1ec]">
                Music Studio
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-[#9da3b0]">
                {isLocalGpuMode
                  ? `Connected to your own GPU engine (${
                      localMusicConfig.engine === 'acestep' ? 'ACE-Step 1.5' : 'DiffRhythm / YuE API'
                    }) for full radio-quality sung songs—100% free with zero API cost.`
                  : `${companionName} writes lyrics, records a studio voice track, and masters it over stereo chords and drums. Switch to Local GPU below for full radio-style singing via ACE-Step 1.5, DiffRhythm, or YuE.`}
              </p>
            </div>

            {/* Song Engine Switcher (Built-in Free Synth vs Local GPU: ACE-Step 1.5 / DiffRhythm / YuE) */}
            <div className="space-y-3 rounded-2xl border border-white/[0.08] bg-[#141822] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Cpu className="h-4 w-4 text-[#e2a66e]" />
                  <span className="text-xs font-semibold text-[#f3f1ec]">Song Engine</span>
                </div>
                {gpuHealth && isLocalGpuMode && (
                  <span
                    className={`inline-flex items-center gap-1.5 text-[11px] font-medium ${
                      gpuHealth.ok ? 'text-emerald-300' : 'text-amber-300'
                    }`}
                  >
                    <span
                      className={`h-2 w-2 rounded-full ${
                        gpuHealth.ok ? 'bg-emerald-400' : 'bg-amber-400'
                      }`}
                    />
                    {gpuHealth.ok ? `Connected (${gpuHealth.latencyMs}ms)` : 'Not reachable'}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
                {(
                  [
                    {
                      id: 'acestep',
                      title: 'ACE-Step 1.5',
                      sub: 'Local GPU · Full singing',
                    },
                    {
                      id: 'custom',
                      title: 'DiffRhythm / YuE',
                      sub: 'Custom local REST API',
                    },
                    {
                      id: 'synth',
                      title: 'Built-in Synth',
                      sub: 'No GPU needed · Instant',
                    },
                  ] as const
                ).map((opt) => {
                  const active = localMusicConfig.engine === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => handleSelectEngine(opt.id)}
                      className={`rounded-xl border px-3 py-2 text-left transition ${
                        active
                          ? 'border-[#e2a66e] bg-[#e2a66e]/15 text-[#f3f1ec]'
                          : 'border-white/[0.08] bg-[#0f1219] text-[#9da3b0] hover:border-white/20 hover:text-[#f3f1ec]'
                      }`}
                    >
                      <div className="text-xs font-semibold">{opt.title}</div>
                      <div className="mt-0.5 text-[10px] opacity-80">{opt.sub}</div>
                    </button>
                  );
                })}
              </div>

              {isLocalGpuMode && (
                <div className="space-y-3 rounded-xl border border-white/[0.06] bg-[#0f1219] p-3">
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <input
                      type="url"
                      value={localMusicConfig.endpointUrl}
                      onChange={(e) => {
                        setGpuHealth(null);
                        setLocalMusicConfig((prev) => ({
                          ...prev,
                          endpointUrl: e.target.value,
                        }));
                      }}
                      placeholder={
                        localMusicConfig.engine === 'acestep'
                          ? 'http://localhost:8001 or https://your-tunnel.trycloudflare.com'
                          : 'http://localhost:8002/generate'
                      }
                      className="min-w-0 flex-1 rounded-lg border border-white/10 bg-[#141822] px-3 py-2 text-xs text-[#f3f1ec] placeholder-[#7f8694] outline-none focus:border-[#e2a66e]/60"
                    />
                    <button
                      type="button"
                      onClick={() => void handleTestGpuConnection()}
                      disabled={testingGpu || !localMusicConfig.endpointUrl.trim()}
                      className="inline-flex min-h-[36px] shrink-0 items-center justify-center gap-1.5 rounded-lg border border-[#e2a66e]/40 bg-[#e2a66e]/15 px-3 text-xs font-semibold text-[#f3f1ec] hover:bg-[#e2a66e]/25 disabled:opacity-50"
                    >
                      {testingGpu ? (
                        <RefreshCw className="h-3.5 w-3.5 animate-spin text-[#e2a66e]" />
                      ) : (
                        <Cpu className="h-3.5 w-3.5 text-[#e2a66e]" />
                      )}
                      {testingGpu ? 'Testing…' : 'Test Connection'}
                    </button>
                  </div>

                  {gpuHealth && (
                    <p
                      className={`text-[11px] leading-relaxed ${
                        gpuHealth.ok ? 'text-emerald-300' : 'text-amber-200'
                      }`}
                    >
                      {gpuHealth.message}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[11px] text-[#8d93a1]">Song Length:</span>
                      {GPU_DURATION_OPTIONS.map((sec) => (
                        <button
                          key={sec}
                          type="button"
                          onClick={() =>
                            setLocalMusicConfig((prev) => ({...prev, durationSeconds: sec}))
                          }
                          className={`rounded-md px-2 py-1 text-[11px] font-medium transition ${
                            localMusicConfig.durationSeconds === sec
                              ? 'bg-[#e2a66e] text-[#14100b]'
                              : 'bg-[#141822] text-[#9da3b0] hover:text-[#f3f1ec]'
                          }`}
                        >
                          {sec}s
                        </button>
                      ))}
                    </div>

                    <button
                      type="button"
                      onClick={() => setShowGpuSetup((prev) => !prev)}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-[#e2a66e] hover:underline"
                    >
                      Windows GPU Setup Guide
                      {showGpuSetup ? (
                        <ChevronUp className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>

                  {showGpuSetup && (
                    <div className="space-y-2.5 border-t border-white/[0.06] pt-3 text-[11px] text-[#c3c8d4]">
                      <p className="leading-relaxed text-[#9da3b0]">
                        These models run on <strong className="text-[#f3f1ec]">your own PC GPU</strong>{' '}
                        (not on this cloud server). On Windows with an NVIDIA GPU (4GB+ VRAM, 6GB+
                        recommended), start <strong className="text-[#f3f1ec]">ACE-Step 1.5</strong>{' '}
                        in API mode:
                      </p>

                      <div className="space-y-2">
                        {ACESTEP_COMMANDS.map((item) => (
                          <div
                            key={item.id}
                            className="rounded-lg border border-white/[0.06] bg-[#0b0e14] p-2"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[10px] font-medium text-[#9da3b0]">
                                {item.label}
                              </span>
                              <button
                                type="button"
                                onClick={() => void handleCopyCommand(item.id, item.command)}
                                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-[#e2a66e] hover:bg-white/5"
                              >
                                {copiedCmdId === item.id ? (
                                  <>
                                    <Check className="h-3 w-3" />
                                    Copied
                                  </>
                                ) : (
                                  <>
                                    <Copy className="h-3 w-3" />
                                    Copy
                                  </>
                                )}
                              </button>
                            </div>
                            <code className="mt-1 block overflow-x-auto whitespace-nowrap font-mono text-[10px] text-[#f3f1ec]">
                              {item.command}
                            </code>
                          </div>
                        ))}
                      </div>

                      <p className="text-[10px] leading-relaxed text-[#8d93a1]">
                        Using the hosted HTTPS app? Paste the{' '}
                        <code className="text-[#f3f1ec]">https://...trycloudflare.com</code> URL
                        from step 4 above so Aria can securely reach your PC without browser blocks.
                      </p>

                      <div className="flex flex-wrap gap-3 pt-0.5 text-[10px]">
                        <a
                          href="https://github.com/ACE-Step/ACE-Step-1.5"
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-[#e2a66e] hover:underline"
                        >
                          ACE-Step 1.5
                          <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                        <a
                          href="https://github.com/ASLP-lab/DiffRhythm"
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-[#e2a66e] hover:underline"
                        >
                          DiffRhythm
                          <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                        <a
                          href="https://github.com/multimodal-art-projection/YuE"
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-[#e2a66e] hover:underline"
                        >
                          YuE
                          <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                      </div>

                      {localMusicConfig.engine === 'custom' && (
                        <p className="rounded-lg bg-[#141822] p-2 text-[10px] leading-relaxed text-[#9da3b0]">
                          Custom API contract: accepts{' '}
                          <code className="text-[#f3f1ec]">
                            POST {'{'}prompt, lyrics, duration{'}'}
                          </code>{' '}
                          and returns raw <code className="text-[#f3f1ec]">audio/*</code> bytes or
                          JSON <code className="text-[#f3f1ec]">{'{audioBase64}'}</code> /{' '}
                          <code className="text-[#f3f1ec]">{'{audioUrl}'}</code>.
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            <form onSubmit={handleComposeMusic} className="space-y-3 rounded-2xl border border-white/[0.08] bg-[#141822] p-4">
              <textarea
                rows={2}
                value={musicPrompt}
                onChange={(e) => setMusicPrompt(e.target.value)}
                placeholder="e.g. Late night drive through neon city lights, soaring chorus, warm analog synths…"
                className="w-full resize-none rounded-xl border border-white/10 bg-[#0f1219] px-3.5 py-2.5 text-sm text-[#f3f1ec] placeholder-[#7f8694] outline-none focus:border-[#e2a66e]/60"
              />

              <div className="flex flex-wrap gap-1.5">
                {MUSIC_GENRES.map((genre) => (
                  <button
                    key={genre}
                    type="button"
                    onClick={() => setMusicGenre(genre)}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                      musicGenre === genre
                        ? 'bg-[#e2a66e] text-[#14100b]'
                        : 'border border-white/[0.08] bg-[#0f1219] text-[#9da3b0] hover:text-[#f3f1ec]'
                    }`}
                  >
                    {genre}
                  </button>
                ))}
              </div>

              {/* Vocal Options */}
              <div className="space-y-2.5 rounded-xl border border-white/[0.06] bg-[#0f1219] p-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Mic className="h-3.5 w-3.5 text-[#e2a66e]" />
                    <span className="text-xs font-medium text-[#f3f1ec]">Add Voice & Lyrics</span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={includeVocals}
                    onClick={() => setIncludeVocals((prev) => !prev)}
                    className={`relative inline-flex h-5 w-10 shrink-0 cursor-pointer items-center rounded-full transition ${
                      includeVocals ? 'bg-[#e2a66e]' : 'bg-white/15'
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 transform rounded-full bg-[#0b0d12] transition ${
                        includeVocals ? 'translate-x-5.5' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                {includeVocals && (
                  <>
                    {!isLocalGpuMode && (
                      <>
                        <div className="flex flex-wrap gap-1.5">
                          {VOCAL_OPTIONS.map((v) => (
                            <button
                              key={v.id}
                              type="button"
                              onClick={() => setVocalVoice(v.id)}
                              className={`rounded-lg border px-2.5 py-1 text-[11px] transition ${
                                vocalVoice === v.id
                                  ? 'border-[#e2a66e] bg-[#e2a66e]/15 text-[#f3f1ec]'
                                  : 'border-white/[0.08] bg-[#141822] text-[#9da3b0] hover:text-[#f3f1ec]'
                              }`}
                            >
                              <span className="font-semibold">{v.label}</span>{' '}
                              <span className="text-[10px] opacity-75">· {v.vibe}</span>
                            </button>
                          ))}
                        </div>

                        <div className="space-y-1">
                          <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8d93a1]">
                            Singing Effect
                          </div>
                          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                            {SINGING_MODES.map((m) => (
                              <button
                                key={m.id}
                                type="button"
                                onClick={() => setVocalMode(m.id)}
                                className={`rounded-lg border px-2.5 py-1.5 text-left transition ${
                                  vocalMode === m.id
                                    ? 'border-[#e2a66e] bg-[#e2a66e]/15 text-[#f3f1ec]'
                                    : 'border-white/[0.08] bg-[#141822] text-[#9da3b0] hover:text-[#f3f1ec]'
                                }`}
                              >
                                <div className="text-[11px] font-semibold">{m.label}</div>
                                <div className="text-[9px] opacity-75">{m.hint}</div>
                              </button>
                            ))}
                          </div>
                        </div>
                      </>
                    )}

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[10px] text-[#8d93a1]">
                        <label htmlFor="studio-lyrics-input" className="font-semibold uppercase tracking-wider">
                          Lyrics (Verse, Chorus, Bridge…)
                        </label>
                        <span className="font-mono">
                          {customLyrics.length.toLocaleString()} / {MAX_LYRICS_CHARS.toLocaleString()}
                        </span>
                      </div>
                      <textarea
                        id="studio-lyrics-input"
                        rows={8}
                        maxLength={MAX_LYRICS_CHARS}
                        value={customLyrics}
                        onChange={(e) => setCustomLyrics(e.target.value)}
                        placeholder={
                          isLocalGpuMode
                            ? '[Verse 1]\nPaste full song lyrics up to 20,000 characters...\n\n[Chorus]\nLeave blank if you want Aria to write lyrics for you.'
                            : 'Paste full song lyrics here (up to 20,000 characters) or leave blank for Aria to write them…'
                        }
                        className="min-h-[180px] w-full resize-y rounded-lg border border-white/[0.08] bg-[#141822] px-3 py-2.5 text-xs leading-relaxed text-[#f3f1ec] placeholder-[#7f8694] outline-none focus:border-[#e2a66e]/50"
                      />
                    </div>
                  </>
                )}
              </div>

              <div className="flex justify-end pt-0.5">
                <button
                  type="submit"
                  disabled={composing || !musicPrompt.trim()}
                  className="inline-flex min-h-[38px] items-center gap-2 rounded-xl bg-[#e2a66e] px-4 text-xs font-semibold text-[#14100b] transition hover:bg-[#eab582] disabled:opacity-50"
                >
                  {composing ? (
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Music className="h-3.5 w-3.5" />
                  )}
                  {gpuProgressText
                    ? gpuProgressText
                    : composeStage === 'beat'
                      ? 'Producing Beat & Lyrics…'
                      : composeStage === 'vocals'
                        ? 'Recording Studio Vocals…'
                        : composeStage === 'tuning'
                          ? 'Tuning Singing Harmonies…'
                          : isLocalGpuMode
                            ? `Generate ${localMusicConfig.durationSeconds}s Song on GPU`
                            : 'Create Full Track'}
                </button>
              </div>
            </form>

            {musicError && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-950/20 px-4 py-3 text-xs text-amber-200">
                {musicError}
              </div>
            )}

            {/* Generated Local GPU Songs Player */}
            {activeLocalSong && (
              <div className="space-y-3 rounded-2xl border border-[#e2a66e]/30 bg-[#141822] p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h3 className="text-base font-semibold text-[#f3f1ec]">
                      {activeLocalSong.title}
                    </h3>
                    <p className="mt-0.5 text-xs text-[#9da3b0]">
                      {activeLocalSong.genre} · {activeLocalSong.durationSeconds}s ·{' '}
                      {activeLocalSong.engine === 'acestep' ? 'ACE-Step 1.5' : 'Custom GPU API'}
                    </p>
                  </div>
                  <a
                    href={activeLocalSong.audioUrl}
                    download={`${safeFileName(activeLocalSong.title)}.${
                      activeLocalSong.mimeType.includes('wav') ? 'wav' : 'mp3'
                    }`}
                    className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-white/12 bg-white/[0.06] px-3 text-[11px] font-medium text-[#f3f1ec] hover:bg-white/10"
                  >
                    <Download className="h-3 w-3 text-[#e2a66e]" />
                    Download Song
                  </a>
                </div>

                <audio
                  key={activeLocalSong.id}
                  src={activeLocalSong.audioUrl}
                  controls
                  className="w-full"
                />

                {activeLocalSong.lyrics && (
                  <div className="rounded-xl border border-white/[0.06] bg-[#0f1219] p-3">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-[#e2a66e]">
                      Lyrics
                    </div>
                    <p className="mt-1 max-h-64 overflow-y-auto whitespace-pre-line text-xs leading-relaxed text-[#f3f1ec]">
                      {activeLocalSong.lyrics}
                    </p>
                  </div>
                )}

                {localSongs.length > 1 && (
                  <div className="space-y-1.5 pt-1">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8d93a1]">
                      Session GPU Songs ({localSongs.length})
                    </div>
                    {localSongs.map((song) => (
                      <div
                        key={song.id}
                        className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs transition ${
                          activeLocalSong.id === song.id
                            ? 'border-[#e2a66e] bg-[#191d28]'
                            : 'border-white/[0.06] bg-[#0f1219] hover:border-white/20'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setSelectedLocalSongId(song.id)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="truncate font-semibold text-[#f3f1ec]">{song.title}</div>
                          <div className="text-[10px] text-[#8d93a1]">
                            {song.genre} · {song.durationSeconds}s ·{' '}
                            {song.engine === 'acestep' ? 'ACE-Step 1.5' : 'Custom API'}
                          </div>
                        </button>
                        <button
                          type="button"
                          aria-label={`Delete ${song.title}`}
                          onClick={() => {
                            URL.revokeObjectURL(song.audioUrl);
                            localSongUrlsRef.current.delete(song.audioUrl);
                            setLocalSongs((prev) => prev.filter((item) => item.id !== song.id));
                            if (selectedLocalSongId === song.id) setSelectedLocalSongId(null);
                          }}
                          className="shrink-0 p-1 text-[#8d93a1] hover:text-rose-300"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {activeTrack ? (
              <div className="space-y-4 rounded-2xl border border-[#e2a66e]/25 bg-[#141822] p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h3 className="text-base font-semibold text-[#f3f1ec]">{activeTrack.title}</h3>
                    <p className="mt-0.5 text-xs text-[#9da3b0]">
                      {activeTrack.genre} · {activeTrack.mood} · {activeTrack.musicalKey}
                      {activeVocalBuffer ? ` · Voice: ${activeTrack.vocalVoice || vocalVoice}` : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleExportWav}
                    disabled={exportingWav}
                    className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-white/12 bg-white/[0.06] px-3 text-[11px] font-medium text-[#f3f1ec] hover:bg-white/10 disabled:opacity-50"
                  >
                    {exportingWav ? (
                      <RefreshCw className="h-3 w-3 animate-spin" />
                    ) : (
                      <Download className="h-3 w-3 text-[#e2a66e]" />
                    )}
                    {exportingWav ? 'Mastering .WAV…' : 'Download Master .WAV'}
                  </button>
                </div>

                {/* Live Audio Visualizer */}
                <div className="overflow-hidden rounded-xl border border-white/[0.06] bg-[#0b0e14] p-2">
                  <canvas
                    ref={canvasRef}
                    width={520}
                    height={80}
                    className="h-[80px] w-full"
                  />
                </div>

                {/* Transport Controls & BPM */}
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => void handleTogglePlay()}
                    disabled={composeStage === 'vocals'}
                    className="inline-flex min-h-[38px] items-center gap-2 rounded-xl bg-[#e2a66e] px-4 text-xs font-semibold text-[#14100b] hover:bg-[#eab582] disabled:opacity-60"
                  >
                    {composeStage === 'vocals' ? (
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                    ) : isPlaying ? (
                      <Square className="h-3.5 w-3.5 fill-current" />
                    ) : (
                      <Play className="h-3.5 w-3.5 fill-current" />
                    )}
                    {composeStage === 'vocals' ? 'Recording…' : isPlaying ? 'Stop' : 'Play'}
                  </button>

                  <button
                    type="button"
                    onClick={() => setLoop((prev) => !prev)}
                    className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border px-3 text-xs font-medium transition ${
                      loop
                        ? 'border-[#e2a66e]/50 bg-[#e2a66e]/15 text-[#e2a66e]'
                        : 'border-white/10 bg-[#0f1219] text-[#8d93a1]'
                    }`}
                  >
                    <Repeat className="h-3.5 w-3.5" />
                    Loop
                  </button>

                  {activeTrack.lyrics.trim() && (
                    <button
                      type="button"
                      onClick={() => void handleRegenerateVocals()}
                      disabled={composing}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-white/10 bg-[#0f1219] px-3 text-xs text-[#d8dce5] hover:border-[#e2a66e]/40 hover:text-[#f3f1ec] disabled:opacity-50"
                    >
                      <Mic className="h-3.5 w-3.5 text-[#e2a66e]" />
                      {activeVocalBuffer ? 'Re-record Voice' : 'Add Voice'}
                    </button>
                  )}

                  <div className="ml-auto flex items-center gap-2 text-xs text-[#c3c8d4]">
                    <span className="font-mono text-[11px]">{bpm} BPM</span>
                    <input
                      type="range"
                      min={65}
                      max={165}
                      value={bpm}
                      onChange={(e) => setBpm(Number(e.target.value))}
                      className="w-20 accent-[#e2a66e]"
                    />
                  </div>
                </div>

                {/* Track Mute Mixer */}
                <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-5">
                  {(
                    [
                      {id: 'vocals', label: 'Vocals'},
                      {id: 'drums', label: 'Drums'},
                      {id: 'bass', label: 'Bass'},
                      {id: 'chords', label: 'Chords'},
                      {id: 'melody', label: 'Melody'},
                    ] as const
                  ).map(({id, label}) => {
                    const isMuted = muted[id];
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => toggleMute(id)}
                        className={`flex min-h-[34px] items-center justify-center gap-1.5 rounded-lg border text-xs font-medium transition ${
                          isMuted
                            ? 'border-white/[0.06] bg-[#0b0e14] text-[#6d7482]'
                            : 'border-[#e2a66e]/35 bg-[#0f1219] text-[#f3f1ec]'
                        }`}
                      >
                        {isMuted ? (
                          <VolumeX className="h-3.5 w-3.5" />
                        ) : (
                          <Volume2 className="h-3.5 w-3.5 text-[#e2a66e]" />
                        )}
                        {label}
                      </button>
                    );
                  })}
                </div>

                {/* Vocal Mix Level & Live Singing Mode Switcher */}
                {activeTrack.lyrics.trim() && (
                  <div className="space-y-2 rounded-xl bg-[#0f1219] p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-[#8d93a1]">
                        Live Singing Mode
                      </span>
                      <div className="flex flex-wrap gap-1">
                        {SINGING_MODES.map((m) => {
                          const active = (activeTrack.vocalMode || vocalMode) === m.id;
                          return (
                            <button
                              key={m.id}
                              type="button"
                              disabled={composeStage === 'tuning'}
                              onClick={() => {
                                setVocalMode(m.id);
                                setTracks((prev) =>
                                  prev.map((t) =>
                                    t.id === activeTrack.id ? {...t, vocalMode: m.id} : t
                                  )
                                );
                                if (isPlaying) {
                                  void (async () => {
                                    stopPlayback();
                                    const raw = vocalBuffersRef.current.get(activeTrack.id) ?? null;
                                    if (!raw) return;
                                    setComposeStage('tuning');
                                    try {
                                      const proc = await getProcessedVocal(
                                        {...activeTrack, vocalMode: m.id},
                                        raw,
                                        bpm,
                                        m.id
                                      );
                                      const ctrl = startSongPlayback(activeTrack, {
                                        initialBpm: bpm,
                                        muted,
                                        loop,
                                        vocalBuffer: proc,
                                        vocalLevel,
                                        onStep: (step) => setActiveStep(step),
                                        onEnd: () => stopPlayback(),
                                      });
                                      playerRef.current = ctrl;
                                      setIsPlaying(true);
                                      drawVisualizer();
                                    } finally {
                                      setComposeStage('idle');
                                    }
                                  })();
                                }
                              }}
                              className={`rounded-md px-2 py-1 text-[10px] font-semibold transition ${
                                active
                                  ? 'bg-[#e2a66e] text-[#14100b]'
                                  : 'bg-[#141822] text-[#9da3b0] hover:text-[#f3f1ec]'
                              }`}
                            >
                              {m.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="flex items-center gap-3 text-[11px] text-[#c3c8d4]">
                      <Mic className="h-3.5 w-3.5 shrink-0 text-[#e2a66e]" />
                      <span className="shrink-0">Vocal Level</span>
                      <input
                        type="range"
                        min={0}
                        max={1.6}
                        step={0.05}
                        value={vocalLevel}
                        onChange={(e) => setVocalLevel(Number(e.target.value))}
                        className="flex-1 accent-[#e2a66e]"
                      />
                      <span className="w-9 text-right font-mono">{Math.round(vocalLevel * 100)}%</span>
                    </div>
                  </div>
                )}

                {/* Beat Playhead Grid */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[10px] text-[#8d93a1]">
                    <span>Mastered Stereo Mix · 4-Bar Groove</span>
                    <span>
                      {activeTrack.chords.map((c) => c.label).filter(Boolean).join(' · ') ||
                        activeTrack.musicalKey}
                    </span>
                  </div>
                  <div className="grid grid-cols-[repeat(16,minmax(0,1fr))] gap-0.5 rounded-lg bg-[#0b0e14] p-2">
                    {Array.from({length: 32}).map((_, idx) => {
                      const hasHit =
                        (!muted.drums &&
                          (activeTrack.drums.kick.includes(idx) ||
                            activeTrack.drums.snare.includes(idx))) ||
                        (!muted.melody && activeTrack.melody.some((m) => m.step === idx));
                      const active = activeStep === idx;
                      return (
                        <div
                          key={idx}
                          className={`h-3.5 rounded-[3px] transition ${
                            active
                              ? 'bg-[#f3f1ec]'
                              : hasHit
                                ? 'bg-[#e2a66e]/70'
                                : 'bg-white/[0.06]'
                          }`}
                        />
                      );
                    })}
                  </div>
                </div>

                {activeTrack.lyrics && (
                  <div className="rounded-xl border border-white/[0.06] bg-[#0f1219] p-3">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-[#e2a66e]">
                      Lyrics
                    </div>
                    <p className="mt-1 whitespace-pre-line text-xs leading-relaxed text-[#f3f1ec]">
                      {activeTrack.lyrics}
                    </p>
                  </div>
                )}
              </div>
            ) : (
              <div className="rounded-2xl border border-white/[0.06] bg-[#12151d] p-8 text-center">
                <Music className="mx-auto h-8 w-8 text-[#e2a66e]/70" />
                <div className="mt-2 text-sm font-semibold text-[#f3f1ec]">No tracks composed yet</div>
                <p className="mt-1 text-xs text-[#8d93a1]">
                  Pick a genre, choose a vocalist, and hit Create Full Track above.
                </p>
              </div>
            )}

            {tracks.length > 1 && (
              <div className="space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[#8d93a1]">
                  Saved Tracks ({tracks.length})
                </h3>
                <div className="space-y-1.5">
                  {tracks.map((tr) => (
                    <div
                      key={tr.id}
                      className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs transition ${
                        activeTrack?.id === tr.id
                          ? 'border-[#e2a66e] bg-[#191d28]'
                          : 'border-white/[0.06] bg-[#12151d] hover:border-white/20'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          stopPlayback();
                          setSelectedTrackId(tr.id);
                        }}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="truncate font-semibold text-[#f3f1ec]">{tr.title}</div>
                        <div className="text-[11px] text-[#8d93a1]">
                          {tr.genre} · {tr.bpm} BPM · {tr.musicalKey}
                          {tr.lyrics ? ` · ${tr.vocalVoice || 'Vocal'}` : ' · Instrumental'}
                        </div>
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete ${tr.title}`}
                        onClick={() => {
                          if (activeTrack?.id === tr.id) stopPlayback();
                          vocalBuffersRef.current.delete(tr.id);
                          setTracks((prev) => prev.filter((item) => item.id !== tr.id));
                          if (selectedTrackId === tr.id) setSelectedTrackId(null);
                        }}
                        className="shrink-0 p-1 text-[#8d93a1] hover:text-rose-300"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <p className="text-[11px] leading-relaxed text-[#7f8694]">
              Local GPU mode connects to open-source singing models like ACE-Step 1.5, DiffRhythm,
              or YuE on your own PC GPU for full radio-quality songs at zero API cost. Built-in
              Synth mode runs instantly in your browser with no GPU required.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
