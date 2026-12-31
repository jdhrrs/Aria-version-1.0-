import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  MessageSquare,
  Brain,
  Smartphone,
  Eye,
  QrCode,
  X,
  Check,
  Copy,
  Newspaper,
  Cpu,
  Code2,
  Palette,
} from 'lucide-react';
import {QRCodeSVG} from 'qrcode.react';
import {
  ActiveTab,
  AutonomousStatus,
  AvatarMode,
  ChatImageAttachment,
  ChatMessage,
  ChatMode,
  COMPANION_PRESETS,
  CompanionSettings,
  DEFAULT_MODEL_PROVIDERS,
  DEFAULT_SETTINGS,
  KnowledgeNote,
  ModelProviderConfig,
  Mood,
  NewsSource,
  NewsStory,
  NewsTopic,
  SearchResult,
  SelfTrainStatus,
  StructuredMemory,
  StudyStyle,
  StudySubject,
  TechStyle,
  TechTopic,
} from './types';
import {CompanionStage} from './components/CompanionStage';
import {ChatPanel} from './components/ChatPanel';
import {NewsPanel, PanelMode} from './components/NewsPanel';
import {MemoryPanel} from './components/MemoryPanel';
import {SetupPanel} from './components/SetupPanel';
import {DeveloperPanel} from './components/DeveloperPanel';
import {StudioPanel} from './components/StudioPanel';
import {PWAInstallButton} from './components/PWAInstallButton';
import {useVoiceEngine} from './hooks/useVoiceEngine';
import {useOnlineStatus} from './hooks/useOnlineStatus';
import {soundEngine} from './lib/soundEffects';

const STORAGE_SETTINGS_KEY = 'aria_companion_settings_v1';
const STORAGE_MESSAGES_KEY = 'aria_companion_messages_v1';
const STORAGE_STUDY_MESSAGES_KEY = 'aria_study_messages_v1';
const STORAGE_STUDY_PREFS_KEY = 'aria_study_prefs_v1';
const STORAGE_TECH_MESSAGES_KEY = 'aria_tech_messages_v1';
const STORAGE_TECH_PREFS_KEY = 'aria_tech_prefs_v1';
const STORAGE_MEMORIES_KEY = 'aria_companion_memories_v1';
const STORAGE_STRUCTURED_MEMORIES_KEY = 'aria_companion_memories_v2';
const STORAGE_KNOWLEDGE_KEY = 'aria_companion_knowledge_v1';

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function persistMessages(key: string, list: ChatMessage[]): void {
  const recent = list.slice(-120);
  // Keep image thumbnails on the 6 most recent messages to avoid blowing localStorage quota
  const trimmed = recent.map((msg, idx) =>
    msg.images && idx < recent.length - 6 ? {...msg, images: undefined} : msg
  );
  try {
    window.localStorage.setItem(key, JSON.stringify(trimmed));
  } catch {
    // Quota fallback: persist conversation text without image payloads
    try {
      const textOnly = recent.map((msg) => (msg.images ? {...msg, images: undefined} : msg));
      window.localStorage.setItem(key, JSON.stringify(textOnly));
    } catch {
      // Ignore quota failures
    }
  }
}

function loadInitialMemories(): StructuredMemory[] {
  try {
    const v2 = window.localStorage.getItem(STORAGE_STRUCTURED_MEMORIES_KEY);
    if (v2) {
      const parsed = JSON.parse(v2) as StructuredMemory[];
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
    // Attempt auto-migration from legacy v1
    const v1 = window.localStorage.getItem(STORAGE_MEMORIES_KEY);
    if (v1) {
      const parsed = JSON.parse(v1) as Array<{id?: string; text?: string; createdAt?: number}>;
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map((item, idx) => ({
          id: item.id || `m-migrated-${idx}-${Date.now()}`,
          type: 'personal' as const,
          topic: (item.text || 'Core User Memory').slice(0, 32).trim(),
          content: item.text || '',
          dateCollected: new Date(item.createdAt || Date.now()).toISOString().slice(0, 10),
          createdAt: item.createdAt || Date.now(),
          confidence: 0.95,
          verified: true,
          tags: ['personal', 'migrated'],
        }));
      }
    }
  } catch {
    // ignore
  }
  return [
    {
      id: 'default-core-1',
      type: 'personal',
      topic: 'Privacy & Alignment',
      content: 'Prefers honest, nuanced dialogue, local offline storage, and source-grounded learning.',
      dateCollected: new Date().toISOString().slice(0, 10),
      createdAt: Date.now() - 86400000,
      confidence: 0.98,
      verified: true,
      tags: ['preference', 'core'],
      category: 'Preferences',
    },
    {
      id: 'default-know-1',
      type: 'knowledge',
      topic: 'Local AI Architecture',
      content: 'Small parameter models (3B to 8B) running on mobile NPU or local endpoints (Ollama/LM Studio) deliver low-latency voice companionship.',
      sourceName: 'System Knowledge',
      license: 'Public Domain',
      dateCollected: new Date().toISOString().slice(0, 10),
      createdAt: Date.now() - 172800000,
      confidence: 0.95,
      verified: true,
      tags: ['architecture', 'edge-ai'],
      category: 'Edge Computing',
    },
  ];
}

function useIsDesktop(): boolean {
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 1024px)').matches : true
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const onChange = () => setIsDesktop(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  return isDesktop;
}

export default function App() {
  const isOnline = useOnlineStatus();
  const isDesktop = useIsDesktop();

  const [settings, setSettings] = useState<CompanionSettings>(() => ({
    ...DEFAULT_SETTINGS,
    ...loadJson<Partial<CompanionSettings>>(STORAGE_SETTINGS_KEY, {}),
  }));

  const [messages, setMessages] = useState<ChatMessage[]>(() =>
    loadJson<ChatMessage[]>(STORAGE_MESSAGES_KEY, [])
  );

  const [studyMessages, setStudyMessages] = useState<ChatMessage[]>(() =>
    loadJson<ChatMessage[]>(STORAGE_STUDY_MESSAGES_KEY, [])
  );

  const [techMessages, setTechMessages] = useState<ChatMessage[]>(() =>
    loadJson<ChatMessage[]>(STORAGE_TECH_MESSAGES_KEY, [])
  );

  const [chatMode, setChatMode] = useState<ChatMode>(() => {
    const prefs = loadJson<{mode?: ChatMode}>(STORAGE_STUDY_PREFS_KEY, {});
    return prefs.mode === 'study' || prefs.mode === 'tech' ? prefs.mode : 'companion';
  });

  const [studySubject, setStudySubject] = useState<StudySubject>(() => {
    const prefs = loadJson<{subject?: StudySubject}>(STORAGE_STUDY_PREFS_KEY, {});
    return prefs.subject ?? 'math';
  });

  const [studyStyle, setStudyStyle] = useState<StudyStyle>(() => {
    const prefs = loadJson<{style?: StudyStyle}>(STORAGE_STUDY_PREFS_KEY, {});
    return prefs.style === 'direct' ? 'direct' : 'guide';
  });

  const [techTopic, setTechTopic] = useState<TechTopic>(() => {
    const prefs = loadJson<{topic?: TechTopic}>(STORAGE_TECH_PREFS_KEY, {});
    return prefs.topic ?? 'code';
  });

  const [techStyle, setTechStyle] = useState<TechStyle>(() => {
    const prefs = loadJson<{style?: TechStyle}>(STORAGE_TECH_PREFS_KEY, {});
    return prefs.style === 'quickfix' ? 'quickfix' : 'triage';
  });

  const [memories, setMemories] = useState<StructuredMemory[]>(loadInitialMemories);

  const [knowledgeNotes, setKnowledgeNotes] = useState<KnowledgeNote[]>(() =>
    loadJson<KnowledgeNote[]>(STORAGE_KNOWLEDGE_KEY, [])
  );

  const [newsPanelMode, setNewsPanelMode] = useState<PanelMode>('learn');
  const [desktopTab, setDesktopTab] = useState<ActiveTab>('chat');
  const [mobileView, setMobileView] = useState<'stage' | ActiveTab>('stage');
  const [activeMood, setActiveMood] = useState<Mood>('neutral');
  const [isThinking, setIsThinking] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [vrmObjectUrl, setVrmObjectUrl] = useState<string | null>(null);
  const [vrmFileName, setVrmFileName] = useState<string | null>(null);
  const [qrOpen, setQrOpen] = useState(false);
  const [qrTarget, setQrTarget] = useState<'live' | 'shared'>('live');
  const [qrCopied, setQrCopied] = useState(false);
  const [autonomousStatus, setAutonomousStatus] = useState<AutonomousStatus | null>(null);
  const [selfTrainStatus, setSelfTrainStatus] = useState<SelfTrainStatus | null>(null);
  const lastAutonomousSyncRef = useRef<number>(0);

  const liveMobileUrl = useMemo(() => {
    if (typeof window === 'undefined') {
      return 'https://ais-dev-j2r2dtqq4tq4l2hn2i2mpf-619333516483.us-west1.run.app';
    }
    return window.location.origin.replace('//ais-pre-', '//ais-dev-');
  }, []);

  const sharedMobileUrl = useMemo(() => {
    if (typeof window === 'undefined') {
      return 'https://ais-pre-j2r2dtqq4tq4l2hn2i2mpf-619333516483.us-west1.run.app';
    }
    return window.location.origin.replace('//ais-dev-', '//ais-pre-');
  }, []);

  const mobileUrl = qrTarget === 'live' ? liveMobileUrl : sharedMobileUrl;

  const messagesRef = useRef(messages);
  const studyMessagesRef = useRef(studyMessages);
  const techMessagesRef = useRef(techMessages);
  const chatModeRef = useRef(chatMode);
  const studySubjectRef = useRef(studySubject);
  const studyStyleRef = useRef(studyStyle);
  const techTopicRef = useRef(techTopic);
  const techStyleRef = useRef(techStyle);
  const memoriesRef = useRef(memories);
  const knowledgeRef = useRef(knowledgeNotes);
  const settingsRef = useRef(settings);

  useEffect(() => {
    messagesRef.current = messages;
    persistMessages(STORAGE_MESSAGES_KEY, messages);
  }, [messages]);

  useEffect(() => {
    studyMessagesRef.current = studyMessages;
    persistMessages(STORAGE_STUDY_MESSAGES_KEY, studyMessages);
  }, [studyMessages]);

  useEffect(() => {
    techMessagesRef.current = techMessages;
    persistMessages(STORAGE_TECH_MESSAGES_KEY, techMessages);
  }, [techMessages]);

  useEffect(() => {
    chatModeRef.current = chatMode;
    studySubjectRef.current = studySubject;
    studyStyleRef.current = studyStyle;
    techTopicRef.current = techTopic;
    techStyleRef.current = techStyle;
    try {
      window.localStorage.setItem(
        STORAGE_STUDY_PREFS_KEY,
        JSON.stringify({mode: chatMode, subject: studySubject, style: studyStyle})
      );
      window.localStorage.setItem(
        STORAGE_TECH_PREFS_KEY,
        JSON.stringify({topic: techTopic, style: techStyle})
      );
    } catch {
      // Ignore quota failures
    }
  }, [chatMode, studySubject, studyStyle, techTopic, techStyle]);

  useEffect(() => {
    memoriesRef.current = memories;
    try {
      window.localStorage.setItem(STORAGE_STRUCTURED_MEMORIES_KEY, JSON.stringify(memories));
    } catch {
      // Ignore quota failures
    }
  }, [memories]);

  useEffect(() => {
    knowledgeRef.current = knowledgeNotes;
    try {
      window.localStorage.setItem(
        STORAGE_KNOWLEDGE_KEY,
        JSON.stringify(knowledgeNotes.slice(0, 500))
      );
    } catch {
      // Ignore quota failures
    }
  }, [knowledgeNotes]);

  useEffect(() => {
    settingsRef.current = settings;
    try {
      window.localStorage.setItem(STORAGE_SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      // Ignore quota failures
    }
  }, [settings]);

  useEffect(() => {
    return () => {
      if (vrmObjectUrl) {
        URL.revokeObjectURL(vrmObjectUrl);
      }
    };
  }, [vrmObjectUrl]);

  const activePreset = useMemo(
    () => COMPANION_PRESETS.find((p) => p.id === settings.presetId) ?? COMPANION_PRESETS[0],
    [settings.presetId]
  );

  const activeMessages =
    chatMode === 'tech' ? techMessages : chatMode === 'study' ? studyMessages : messages;

  const latestAssistantMessage = useMemo(() => {
    for (let i = activeMessages.length - 1; i >= 0; i -= 1) {
      if (activeMessages[i].role === 'assistant') return activeMessages[i];
    }
    return null;
  }, [activeMessages]);

  const sendMessageRef = useRef<
    (text: string, focusArticle?: NewsStory, images?: ChatImageAttachment[]) => void
  >(() => undefined);

  const voice = useVoiceEngine({
    voice: settings.voice,
    engine: settings.voiceEngine,
    handsFree: settings.handsFree,
    onFinalTranscript: useCallback((spokenText: string) => {
      sendMessageRef.current(spokenText);
    }, []),
  });

  const prevListeningRef = useRef(false);
  useEffect(() => {
    const wasListening = prevListeningRef.current;
    prevListeningRef.current = voice.isListening;
    if (wasListening === voice.isListening) return;
    if (!settingsRef.current.voiceCuesEnabled) return;
    if (voice.isListening) {
      soundEngine.playListenStart();
    } else {
      soundEngine.playListenStop();
    }
  }, [voice.isListening]);

  // Tactile click feedback for buttons/tabs (honors uiSoundsEnabled toggle)
  // and unlocks ambient bed smoothly on the first user gesture if enabled.
  useEffect(() => {
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (settingsRef.current.ambientSound !== 'off') {
        soundEngine.setAmbient(settingsRef.current.ambientSound, settingsRef.current.ambientVolume);
      }
      if (!settingsRef.current.uiSoundsEnabled) return;
      const btn = target.closest('button');
      if (!btn || btn.disabled) return;
      if (btn.textContent?.trim() === 'Test cue') return;
      if (btn.getAttribute('role') === 'tab' || btn.closest('nav')) {
        soundEngine.playSwitch();
      } else {
        soundEngine.playClick();
      }
    };
    document.addEventListener('pointerdown', handlePointerDown, {passive: true});
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      soundEngine.dispose();
    };
  }, []);

  useEffect(() => {
    soundEngine.setAmbientVolume(settings.ambientVolume);
  }, [settings.ambientVolume]);

  useEffect(() => {
    if (isThinking && settings.thinkingSoundEnabled) {
      soundEngine.startThinking();
    } else {
      soundEngine.stopThinking();
    }
  }, [isThinking, settings.thinkingSoundEnabled]);

  const handleSendMessage = useCallback(
    async (rawText: string, focusArticle?: NewsStory, images?: ChatImageAttachment[]) => {
      const text = rawText.trim();
      const hasImages = Boolean(images && images.length > 0);
      if (!text && !hasImages) return;

      setErrorMessage(null);
      voice.unlockAudio();
      soundEngine.unlock();
      voice.stopSpeaking();

      const userMsg: ChatMessage = {
        id: `u-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        role: 'user',
        text: text || 'Read and help solve this image.',
        images: hasImages
          ? images!.map(({mimeType, dataUrl, name}) => ({mimeType, dataUrl, name}))
          : undefined,
        timestamp: Date.now(),
      };

      const isStudyTurn = !focusArticle && chatModeRef.current === 'study';
      const isTechTurn = !focusArticle && chatModeRef.current === 'tech';
      const isIsolated = isStudyTurn || isTechTurn;
      const targetMessages = isTechTurn
        ? techMessagesRef.current
        : isStudyTurn
          ? studyMessagesRef.current
          : messagesRef.current;
      const appendMessage = (msg: ChatMessage) => {
        if (isTechTurn) {
          setTechMessages((prev) => [...prev, msg]);
        } else if (isStudyTurn) {
          setStudyMessages((prev) => [...prev, msg]);
        } else {
          setMessages((prev) => [...prev, msg]);
        }
      };

      const historySnapshot = targetMessages.slice(-16).map((m) => ({
        role: m.role,
        text: m.text,
      }));

      appendMessage(userMsg);
      setIsThinking(true);

      try {
        const res = await fetch('/api/chat', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            message: text,
            images: hasImages
              ? images!.map(({mimeType, data}) => ({mimeType, data}))
              : undefined,
            history: historySnapshot,
            providerConfig: settingsRef.current.modelProvider || DEFAULT_MODEL_PROVIDERS.gemini,
            facts: isIsolated
              ? []
              : memoriesRef.current.map((f) => `[${f.type.toUpperCase()}] ${f.topic}: ${f.content}`),
            knowledgeNotes: isIsolated
              ? []
              : knowledgeRef.current.map((k) => ({
                  topic: k.topic,
                  category: k.category,
                  summary: k.summary,
                  keyPoints: k.keyPoints,
                })),
            personaName: settingsRef.current.name,
            personaPrompt: settingsRef.current.personaPrompt,
            responseLength: settingsRef.current.responseLength,
            newsEnabled: isIsolated ? false : settingsRef.current.newsEnabled,
            newsTopics: settingsRef.current.newsTopics,
            webSearchEnabled: settingsRef.current.webSearchEnabled,
            focusArticle: isIsolated ? null : (focusArticle ?? null),
            studyMode: isStudyTurn,
            studySubject: studySubjectRef.current,
            studyStyle: studyStyleRef.current,
            techMode: isTechTurn,
            techTopic: techTopicRef.current,
            techStyle: techStyleRef.current,
          }),
        });

        const payload = (await res.json()) as {
          reply?: string;
          mood?: Mood;
          newMemories?: string[];
          newKnowledge?: Array<{topic: string; summary: string}>;
          sources?: NewsSource[];
          searchQuery?: string;
          error?: string;
        };

        if (!res.ok || !payload.reply) {
          throw new Error(payload.error || 'Unable to generate a reply right now.');
        }

        const nextMood: Mood = payload.mood ?? 'neutral';
        setActiveMood(nextMood);

        const assistantMsg: ChatMessage = {
          id: `a-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          role: 'assistant',
          text: payload.reply,
          mood: nextMood,
          sources: Array.isArray(payload.sources) ? payload.sources : undefined,
          searchQuery: typeof payload.searchQuery === 'string' ? payload.searchQuery : undefined,
          timestamp: Date.now(),
        };

        appendMessage(assistantMsg);

        if (!isIsolated && Array.isArray(payload.newMemories) && payload.newMemories.length > 0) {
          setMemories((prev) => {
            const existing = new Set(prev.map((item) => item.content.toLowerCase().trim()));
            const additions: StructuredMemory[] = [];
            for (const candidate of payload.newMemories!) {
              const cleaned = candidate.trim();
              if (cleaned && !existing.has(cleaned.toLowerCase())) {
                existing.add(cleaned.toLowerCase());
                additions.push({
                  id: `m-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                  type: 'personal',
                  topic: 'Personal Memory',
                  content: cleaned,
                  dateCollected: new Date().toISOString().slice(0, 10),
                  createdAt: Date.now(),
                  confidence: 0.9,
                  verified: false,
                  tags: ['chat-learned', 'personal'],
                });
              }
            }
            return additions.length > 0 ? [...additions, ...prev] : prev;
          });
        }

        if (!isIsolated && Array.isArray(payload.newKnowledge) && payload.newKnowledge.length > 0) {
          setMemories((prev) => {
            const existingTopics = new Set(
              prev.map((item) => `${item.topic.toLowerCase()}::${item.content.toLowerCase()}`)
            );
            const additions: StructuredMemory[] = [];
            for (const entry of payload.newKnowledge!) {
              const topic = entry.topic?.trim();
              const summary = entry.summary?.trim();
              if (topic && summary && !existingTopics.has(`${topic.toLowerCase()}::${summary.toLowerCase()}`)) {
                existingTopics.add(`${topic.toLowerCase()}::${summary.toLowerCase()}`);
                additions.push({
                  id: `k-mem-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                  type: 'knowledge',
                  topic,
                  content: summary,
                  dateCollected: new Date().toISOString().slice(0, 10),
                  createdAt: Date.now(),
                  confidence: 0.92,
                  verified: false,
                  category: 'Learned in Chat',
                  tags: ['knowledge', 'chat'],
                  sourceName: 'Chat Discussion',
                });
              }
            }
            return additions.length > 0 ? [...additions, ...prev] : prev;
          });

          setKnowledgeNotes((prev) => {
            const existingTopics = new Set(prev.map((item) => item.topic.toLowerCase()));
            const additions: KnowledgeNote[] = [];
            for (const entry of payload.newKnowledge!) {
              const topic = entry.topic?.trim();
              const summary = entry.summary?.trim();
              if (topic && summary && !existingTopics.has(topic.toLowerCase())) {
                existingTopics.add(topic.toLowerCase());
                additions.push({
                  id: `k-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                  topic,
                  category: 'Learned in Chat',
                  summary,
                  keyPoints: [],
                  sources: Array.isArray(payload.sources) ? payload.sources.slice(0, 3) : [],
                  learnedAt: Date.now(),
                });
              }
            }
            return additions.length > 0 ? [...additions, ...prev] : prev;
          });
        }

        if (settingsRef.current.voiceCuesEnabled) {
          soundEngine.playReplyReady();
        }
        if (settingsRef.current.autoSpeak) {
          void voice.speak(payload.reply, nextMood);
        }
      } catch (err) {
        if (settingsRef.current.voiceCuesEnabled) {
          soundEngine.playError();
        }
        const msg =
          err instanceof Error
            ? err.message
            : 'Connection interrupted. Check your network and try again.';
        setErrorMessage(msg);
      } finally {
        setIsThinking(false);
      }
    },
    [voice]
  );

  useEffect(() => {
    sendMessageRef.current = handleSendMessage;
  }, [handleSendMessage]);

  const handleUpdateSettings = useCallback((patch: Partial<CompanionSettings>) => {
    setSettings((prev) => ({...prev, ...patch}));
  }, []);

  const handleTogglePreferredTopic = useCallback((topic: NewsTopic) => {
    setSettings((prev) => {
      const exists = prev.newsTopics.includes(topic);
      if (exists && prev.newsTopics.length === 1) return prev;
      const next = exists
        ? prev.newsTopics.filter((t) => t !== topic)
        : [...prev.newsTopics.slice(-2), topic];
      return {...prev, newsTopics: next};
    });
  }, []);

  const handleDiscussStory = useCallback(
    (story: NewsStory) => {
      setChatMode('companion');
      setDesktopTab('chat');
      setMobileView('chat');
      void handleSendMessage(
        `What do you think about this story from ${story.source}: "${story.title}"?`,
        story
      );
    },
    [handleSendMessage]
  );

  const handleSearchAsk = useCallback(
    (result: SearchResult, query: string) => {
      setChatMode('companion');
      setDesktopTab('chat');
      setMobileView('chat');
      const story: NewsStory = {
        id: `search-${Date.now()}`,
        title: result.title,
        summary: result.snippet,
        url: result.url,
        source: result.source,
        topic: 'top',
        publishedAt: new Date().toISOString(),
      };
      void handleSendMessage(
        `I looked up "${query}" and found "${result.title}" (${result.source}). Tell me what you take from it.`,
        story
      );
    },
    [handleSendMessage]
  );

  const handleSelectPreset = useCallback((presetId: string) => {
    const preset = COMPANION_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setSettings((prev) => ({
      ...prev,
      presetId: preset.id,
      name: preset.name,
      personaPrompt: preset.defaultPrompt,
      voice: preset.defaultVoice,
      avatarMode: 'portrait',
    }));
  }, []);

  const handleSelectVrmFile = useCallback((file: File) => {
    setVrmObjectUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return URL.createObjectURL(file);
    });
    setVrmFileName(file.name);
    setSettings((prev) => ({...prev, avatarMode: 'vrm'}));
  }, []);

  const handleToggleAvatarMode = useCallback((mode: AvatarMode) => {
    setSettings((prev) => ({...prev, avatarMode: mode}));
  }, []);

  const handleUpdateModelProvider = useCallback((provider: ModelProviderConfig) => {
    setSettings((prev) => ({
      ...prev,
      modelProvider: provider,
    }));
  }, []);

  const handleAddMemory = useCallback(
    (memoryData: Omit<StructuredMemory, 'id' | 'createdAt'>) => {
      setMemories((prev) => [
        {
          ...memoryData,
          id: `m-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          createdAt: Date.now(),
        },
        ...prev,
      ]);
    },
    []
  );

  const handleUpdateMemory = useCallback((id: string, patch: Partial<StructuredMemory>) => {
    setMemories((prev) => prev.map((m) => (m.id === id ? {...m, ...patch} : m)));
  }, []);

  const handleDeleteMemory = useCallback((id: string) => {
    setMemories((prev) => prev.filter((f) => f.id !== id));
  }, []);

  const handleDeduplicateMemories = useCallback(() => {
    let removedCount = 0;
    const seenHashes = new Set<string>();
    const seenTexts = new Set<string>();
    const unique: StructuredMemory[] = [];
    let duplicateGroups = 0;

    for (const mem of memoriesRef.current) {
      const normalized = (mem.content || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      const hashKey = mem.contentHash || normalized;
      if (seenHashes.has(hashKey) || (normalized && seenTexts.has(normalized))) {
        removedCount += 1;
        duplicateGroups += 1;
      } else {
        if (hashKey) seenHashes.add(hashKey);
        if (normalized) seenTexts.add(normalized);
        unique.push(mem);
      }
    }

    setMemories(unique);
    return {removedCount, duplicateGroups};
  }, []);

  const handleSaveKnowledge = useCallback(
    (entry: Omit<KnowledgeNote, 'id' | 'learnedAt'>) => {
      const topic = entry.topic.trim();
      const category = entry.category.trim() || 'General Knowledge';
      const summary = entry.summary.trim();

      setKnowledgeNotes((prev) => {
        const idx = prev.findIndex(
          (item) => item.topic.toLowerCase() === topic.toLowerCase()
        );
        const nextItem: KnowledgeNote = {
          id: idx >= 0 ? prev[idx].id : `k-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          topic,
          category,
          summary,
          keyPoints: entry.keyPoints,
          sources: entry.sources,
          learnedAt: Date.now(),
          confidence: entry.confidence,
          verified: entry.verified,
          license: entry.license,
          contentHash: entry.contentHash,
        };
        if (idx >= 0) {
          const rest = prev.filter((_, i) => i !== idx);
          return [nextItem, ...rest];
        }
        return [nextItem, ...prev];
      });

      // Also persist into structured memory knowledge base outside the knowledge updater
      setMemories((mPrev) => {
        const mIdx = mPrev.findIndex(
          (m) => m.type === 'knowledge' && m.topic.toLowerCase() === topic.toLowerCase()
        );
        const memItem: StructuredMemory = {
          id: mIdx >= 0 ? mPrev[mIdx].id : `mem-k-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          type: 'knowledge',
          topic,
          content: summary,
          keyPoints: entry.keyPoints,
          sourceUrl: entry.sources?.[0]?.url,
          sourceName: entry.sources?.[0]?.source || 'Web Learner',
          license: entry.license || 'Open Web',
          dateCollected: new Date().toISOString().slice(0, 10),
          createdAt: Date.now(),
          confidence: entry.confidence ?? 0.95,
          verified: entry.verified ?? false,
          tags: ['research', category.toLowerCase()],
          category,
          contentHash: entry.contentHash,
        };
        if (mIdx >= 0) {
          const rest = mPrev.filter((_, i) => i !== mIdx);
          return [memItem, ...rest];
        }
        return [memItem, ...mPrev];
      });
    },
    []
  );

  const handleToggleVerifyKnowledge = useCallback((id: string) => {
    setKnowledgeNotes((prev) =>
      prev.map((item) => (item.id === id ? {...item, verified: !item.verified} : item))
    );
  }, []);

  const handleDeleteKnowledge = useCallback((id: string) => {
    setKnowledgeNotes((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const handleAskKnowledge = useCallback(
    (note: KnowledgeNote) => {
      setChatMode('companion');
      setDesktopTab('chat');
      setMobileView('chat');
      void handleSendMessage(
        `Let's talk about what you learned on "${note.topic}". Give me your take or quiz me on it.`
      );
    },
    [handleSendMessage]
  );

  const handleOpenWebLearner = useCallback(() => {
    setNewsPanelMode('learn');
    setDesktopTab('news');
    setMobileView('news');
  }, []);

  const mergeAutonomousNotes = useCallback((status: AutonomousStatus) => {
    setAutonomousStatus(status);
    const incoming = status.recentNotes;
    if (!Array.isArray(incoming) || incoming.length === 0) return;

    const maxLearnedAt = incoming.reduce((acc, n) => Math.max(acc, n.learnedAt || 0), lastAutonomousSyncRef.current);
    lastAutonomousSyncRef.current = maxLearnedAt;

    setKnowledgeNotes((prev) => {
      const existingTopics = new Set(prev.map((item) => item.topic.toLowerCase()));
      const additions: KnowledgeNote[] = [];
      for (const note of incoming) {
        if (!note.topic || !note.summary) continue;
        if (existingTopics.has(note.topic.toLowerCase())) continue;
        existingTopics.add(note.topic.toLowerCase());
        additions.push({
          id: note.id,
          topic: note.topic,
          category: note.category || 'Autonomous Learning',
          summary: note.summary,
          keyPoints: Array.isArray(note.keyPoints) ? note.keyPoints : [],
          sources: Array.isArray(note.sources) ? note.sources : [],
          learnedAt: note.learnedAt || Date.now(),
          confidence: note.confidence ?? 0.9,
          verified: false,
          license: note.license,
          contentHash: note.contentHash,
        });
      }
      return additions.length > 0 ? [...additions, ...prev].slice(0, 500) : prev;
    });

    setMemories((prev) => {
      const existingKeys = new Set(
        prev.map((m) => m.contentHash || `${m.type}::${m.topic.toLowerCase()}`)
      );
      const additions: StructuredMemory[] = [];
      for (const note of incoming) {
        const key = note.contentHash || `knowledge::${note.topic.toLowerCase()}`;
        if (existingKeys.has(key)) continue;
        existingKeys.add(key);
        additions.push({
          id: `mem-${note.id}`,
          type: 'knowledge',
          topic: note.topic,
          content: note.summary,
          keyPoints: Array.isArray(note.keyPoints) ? note.keyPoints : [],
          sourceUrl: note.sources?.[0]?.url,
          sourceName: note.sources?.[0]?.source || 'Autonomous Web Learner',
          license: note.license || 'Public Web Citation',
          dateCollected: note.dateCollected || new Date().toISOString().slice(0, 10),
          createdAt: note.learnedAt || Date.now(),
          confidence: note.confidence ?? 0.9,
          verified: false,
          tags: ['autonomous', note.origin.replace('autonomous-', '')],
          category: note.category || 'Autonomous Learning',
          contentHash: note.contentHash,
        });
      }
      return additions.length > 0 ? [...additions, ...prev] : prev;
    });
  }, []);

  // Poll backend autonomous web learner + self-trainer gently (skips when tab is hidden)
  useEffect(() => {
    if (!isOnline) return;
    let cancelled = false;

    const poll = async (initial = false) => {
      if (!initial && document.hidden) return;
      try {
        const sinceParam = initial ? 0 : lastAutonomousSyncRef.current;
        const [autoRes, trainRes] = await Promise.all([
          fetch(`/api/autonomous/status?since=${sinceParam}`),
          fetch('/api/self-train/status'),
        ]);
        if (autoRes.ok && !cancelled) {
          const status = (await autoRes.json()) as AutonomousStatus;
          if (!cancelled) mergeAutonomousNotes(status);
        }
        if (trainRes.ok && !cancelled) {
          const trainData = (await trainRes.json()) as SelfTrainStatus;
          if (!cancelled) setSelfTrainStatus(trainData);
        }
      } catch {
        // Ignore transient offline polls
      }
    };

    void poll(true);
    const id = window.setInterval(() => void poll(false), 45_000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [isOnline, mergeAutonomousNotes]);

  const handleToggleSelfTrain = useCallback(async (enabled: boolean) => {
    try {
      const res = await fetch('/api/self-train/config', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({enabled}),
      });
      if (res.ok) {
        const status = (await res.json()) as SelfTrainStatus;
        setSelfTrainStatus(status);
      }
    } catch {
      // Resyncs on next poll
    }
  }, []);

  const handleUpdateSelfTrainInterval = useCallback(async (intervalMinutes: number) => {
    try {
      const res = await fetch('/api/self-train/config', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({intervalMinutes}),
      });
      if (res.ok) {
        const status = (await res.json()) as SelfTrainStatus;
        setSelfTrainStatus(status);
      }
    } catch {
      // Ignore
    }
  }, []);

  const handleRunSelfTrainNow = useCallback(async () => {
    setSelfTrainStatus((prev) => (prev ? {...prev, running: true, lastError: null} : prev));
    try {
      const res = await fetch('/api/self-train/run-now', {method: 'POST'});
      if (res.ok) {
        const data = (await res.json()) as {status?: SelfTrainStatus};
        if (data.status) setSelfTrainStatus(data.status);
      }
    } catch {
      setSelfTrainStatus((prev) => (prev ? {...prev, running: false} : prev));
    }
  }, []);

  const handleDeleteSelfLesson = useCallback(async (id: string) => {
    try {
      const res = await fetch(`/api/self-train/lessons/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        const data = (await res.json()) as {status?: SelfTrainStatus};
        if (data.status) setSelfTrainStatus(data.status);
      }
    } catch {
      // Ignore
    }
  }, []);

  const handleToggleAutonomous = useCallback(
    async (enabled: boolean) => {
      handleUpdateSettings({autonomousCuriosity: enabled});
      try {
        const res = await fetch('/api/autonomous/config', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({enabled}),
        });
        if (res.ok) {
          const status = (await res.json()) as AutonomousStatus;
          mergeAutonomousNotes(status);
        }
      } catch {
        // Will resync on next poll
      }
    },
    [handleUpdateSettings, mergeAutonomousNotes]
  );

  const handleUpdateAutonomousInterval = useCallback(
    async (intervalMinutes: number) => {
      try {
        const res = await fetch('/api/autonomous/config', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({intervalMinutes}),
        });
        if (res.ok) {
          const status = (await res.json()) as AutonomousStatus;
          mergeAutonomousNotes(status);
        }
      } catch {
        // Ignore
      }
    },
    [mergeAutonomousNotes]
  );

  const handleAddCustomTopic = useCallback(
    async (topic: string) => {
      const cleaned = topic.trim();
      if (!cleaned) return;
      const current = autonomousStatus?.customTopics ?? [];
      if (current.some((t) => t.toLowerCase() === cleaned.toLowerCase())) return;
      try {
        const res = await fetch('/api/autonomous/config', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({customTopics: [cleaned, ...current]}),
        });
        if (res.ok) {
          const status = (await res.json()) as AutonomousStatus;
          mergeAutonomousNotes(status);
        }
      } catch {
        // Ignore
      }
    },
    [autonomousStatus?.customTopics, mergeAutonomousNotes]
  );

  const handleRemoveCustomTopic = useCallback(
    async (topic: string) => {
      const next = (autonomousStatus?.customTopics ?? []).filter((t) => t !== topic);
      try {
        const res = await fetch('/api/autonomous/config', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({customTopics: next}),
        });
        if (res.ok) {
          const status = (await res.json()) as AutonomousStatus;
          mergeAutonomousNotes(status);
        }
      } catch {
        // Ignore
      }
    },
    [autonomousStatus?.customTopics, mergeAutonomousNotes]
  );

  const handleRunAutonomousNow = useCallback(async () => {
    setAutonomousStatus((prev) => (prev ? {...prev, running: true, lastError: null} : prev));
    try {
      const res = await fetch('/api/autonomous/run-now', {method: 'POST'});
      if (res.ok) {
        const data = (await res.json()) as {status?: AutonomousStatus};
        if (data.status) mergeAutonomousNotes(data.status);
      }
    } catch {
      setAutonomousStatus((prev) => (prev ? {...prev, running: false} : prev));
    }
  }, [mergeAutonomousNotes]);

  const handleDiscoverDatasetsNow = useCallback(async () => {
    setAutonomousStatus((prev) =>
      prev ? {...prev, running: true, currentTopic: 'Scanning open training datasets on the web', lastError: null} : prev
    );
    try {
      const res = await fetch('/api/autonomous/discover-datasets', {method: 'POST'});
      if (res.ok) {
        const data = (await res.json()) as {status?: AutonomousStatus};
        if (data.status) mergeAutonomousNotes(data.status);
      }
    } catch {
      setAutonomousStatus((prev) => (prev ? {...prev, running: false, currentTopic: null} : prev));
    }
  }, [mergeAutonomousNotes]);

  const handleClearChat = useCallback(() => {
    voice.stopSpeaking();
    if (chatModeRef.current === 'tech') {
      setTechMessages([]);
    } else if (chatModeRef.current === 'study') {
      setStudyMessages([]);
    } else {
      setMessages([]);
    }
    setActiveMood('neutral');
    setErrorMessage(null);
  }, [voice]);

  const handleExportBackup = useCallback(() => {
    const backup = {
      exportedAt: new Date().toISOString(),
      settings,
      memories,
      knowledgeNotes,
      messages,
      studyMessages,
      techMessages,
    };
    const blob = new Blob([JSON.stringify(backup, null, 2)], {type: 'application/json'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${settings.name.toLowerCase().replace(/[^a-z0-9]/g, '') || 'aria'}-backup.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }, [knowledgeNotes, memories, messages, settings, studyMessages, techMessages]);

  const handleClearAllData = useCallback(() => {
    voice.stopSpeaking();
    soundEngine.stopThinking();
    soundEngine.setAmbient('off', 0);
    setMessages([]);
    setStudyMessages([]);
    setTechMessages([]);
    setMemories([]);
    setKnowledgeNotes([]);
    setSettings(DEFAULT_SETTINGS);
    setActiveMood('neutral');
    setErrorMessage(null);
    try {
      window.localStorage.removeItem(STORAGE_SETTINGS_KEY);
      window.localStorage.removeItem(STORAGE_MESSAGES_KEY);
      window.localStorage.removeItem(STORAGE_STUDY_MESSAGES_KEY);
      window.localStorage.removeItem(STORAGE_STUDY_PREFS_KEY);
      window.localStorage.removeItem(STORAGE_TECH_MESSAGES_KEY);
      window.localStorage.removeItem(STORAGE_TECH_PREFS_KEY);
      window.localStorage.removeItem(STORAGE_MEMORIES_KEY);
      window.localStorage.removeItem(STORAGE_KNOWLEDGE_KEY);
    } catch {
      // Ignore
    }
  }, [voice]);

  const handleReplayLast = useCallback(() => {
    if (latestAssistantMessage) {
      void voice.speak(latestAssistantMessage.text, latestAssistantMessage.mood ?? activeMood);
    }
  }, [activeMood, latestAssistantMessage, voice]);

  return (
    <div className="flex h-[100dvh] w-full flex-col overflow-hidden bg-[#0b0d12] text-[#f3f1ec]">
      {/* Compact single-row 3-zone top bar */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-white/[0.08] bg-[#0b0d12]/95 px-4 pt-safe backdrop-blur-md xl:gap-8 xl:px-5">
        <span className="font-display text-lg font-medium tracking-tight text-[#f3f1ec] whitespace-nowrap shrink-0">
          {settings.name || 'Aria'}
        </span>

        {/* Desktop tab navigation */}
        <nav className="hidden lg:flex items-center gap-4 text-sm font-medium xl:gap-6">
          {(
            [
              {id: 'chat', label: 'Chat'},
              {id: 'studio', label: 'Studio'},
              {id: 'news', label: 'Learn & Train'},
              {id: 'memory', label: 'Memory'},
              {id: 'setup', label: 'Setup'},
              {id: 'developer', label: 'Developer'},
            ] as const
          ).map((tab) => {
            const active = desktopTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setDesktopTab(tab.id)}
                className={`relative py-1 transition whitespace-nowrap shrink-0 ${
                  active ? 'text-[#f3f1ec]' : 'text-[#8d93a1] hover:text-[#d8dce5]'
                }`}
              >
                {tab.label}
                {active && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 -bottom-[17px] h-[2px] bg-[#e2a66e]"
                  />
                )}
              </button>
            );
          })}
        </nav>

        <div className="flex items-center gap-2 shrink-0 xl:gap-2.5">
          {/* Active Model Engine Indicator Pill */}
          <button
            type="button"
            onClick={() => {
              setDesktopTab('setup');
              setMobileView('setup');
            }}
            className="hidden sm:inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1 text-xs text-[#d8dce5] transition hover:border-[#e2a66e]/50 hover:text-[#f3f1ec]"
            title={`Active Engine: ${settings.modelProvider?.modelName || 'gemini-3.5-flash-lite'} (${settings.modelProvider?.provider || 'gemini'}). Click to reconfigure.`}
          >
            <Cpu className="h-3 w-3 shrink-0 text-[#e2a66e]" />
            <span className="font-mono text-[11px] text-[#e2a66e] max-w-[110px] truncate xl:max-w-[140px]">
              {settings.modelProvider?.modelName || 'gemini-3.5-flash-lite'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setQrOpen(true)}
            className="hidden lg:inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-white/12 px-3 text-xs font-medium text-[#d8dce5] transition hover:border-[#e2a66e]/50 hover:text-[#f3f1ec] whitespace-nowrap shrink-0"
          >
            <QrCode className="h-3.5 w-3.5" />
            Phone QR
          </button>
          <PWAInstallButton />
          <button
            type="button"
            onClick={() => {
              setDesktopTab('setup');
              setMobileView('setup');
            }}
            className="hidden sm:inline-flex min-h-[36px] items-center rounded-lg border border-white/10 px-3 text-xs font-medium text-[#d8dce5] transition hover:border-[#e2a66e]/50 hover:text-[#f3f1ec] whitespace-nowrap shrink-0 lg:hidden"
          >
            Setup
          </button>
        </div>
      </header>

      {/* Main Content Area: Full 2-column split on desktop, single full-screen view on mobile */}
      <main className="relative flex min-h-0 flex-1 overflow-hidden">
        {isDesktop ? (
          /* Desktop split layout */
          <div className="flex h-full w-full min-h-0">
            <div className="relative min-w-0 flex-1 border-r border-white/[0.08]">
              <CompanionStage
                name={settings.name || 'Aria'}
                portraitUrl={activePreset.portraitUrl}
                avatarMode={settings.avatarMode}
                mood={activeMood}
                audioLevel={voice.audioLevel}
                speechShape={voice.speechShape}
                isListening={voice.isListening}
                isSpeaking={voice.isSpeaking}
                isThinking={isThinking}
                isSynthesizing={voice.isSynthesizing}
                latestReply={latestAssistantMessage?.text ?? ''}
                interimTranscript={voice.interimTranscript}
                vrmObjectUrl={vrmObjectUrl}
                vrmFileName={vrmFileName}
                onSelectVrmFile={handleSelectVrmFile}
                onToggleMode={handleToggleAvatarMode}
                onToggleMic={voice.toggleListening}
                onStopSpeaking={voice.stopSpeaking}
                onReplayLast={handleReplayLast}
              />
            </div>

            <aside className="flex h-full w-[42%] max-w-[560px] min-w-[380px] flex-col bg-[#0e1118]">
              {desktopTab === 'chat' && (
                <ChatPanel
                  companionName={settings.name || 'Aria'}
                  chatMode={chatMode}
                  studySubject={studySubject}
                  studyStyle={studyStyle}
                  techTopic={techTopic}
                  techStyle={techStyle}
                  messages={activeMessages}
                  isThinking={isThinking}
                  isListening={voice.isListening}
                  interimTranscript={voice.interimTranscript}
                  errorMessage={errorMessage}
                  voiceNotice={voice.voiceNotice}
                  onChangeMode={(mode) => {
                    setChatMode(mode);
                    setErrorMessage(null);
                  }}
                  onChangeSubject={setStudySubject}
                  onChangeStudyStyle={setStudyStyle}
                  onChangeTechTopic={setTechTopic}
                  onChangeTechStyle={setTechStyle}
                  onSend={(txt, imgs) => void handleSendMessage(txt, undefined, imgs)}
                  onToggleMic={voice.toggleListening}
                  onReplay={(txt, mood) => void voice.speak(txt, mood ?? activeMood)}
                  onClearChat={handleClearChat}
                />
              )}
              {desktopTab === 'studio' && (
                <StudioPanel companionName={settings.name || 'Aria'} />
              )}
              {desktopTab === 'news' && (
                <NewsPanel
                  companionName={settings.name || 'Aria'}
                  newsEnabled={settings.newsEnabled}
                  newsTopics={settings.newsTopics}
                  knowledgeNotes={knowledgeNotes}
                  mode={newsPanelMode}
                  onChangeMode={setNewsPanelMode}
                  onToggleNewsEnabled={(enabled) => handleUpdateSettings({newsEnabled: enabled})}
                  onTogglePreferredTopic={handleTogglePreferredTopic}
                  onDiscussStory={handleDiscussStory}
                  onSearchAsk={handleSearchAsk}
                  onSaveKnowledge={handleSaveKnowledge}
                  onToggleVerifyKnowledge={handleToggleVerifyKnowledge}
                  onDeleteKnowledge={handleDeleteKnowledge}
                  onAskKnowledge={handleAskKnowledge}
                  autonomousStatus={autonomousStatus}
                  onToggleAutonomous={handleToggleAutonomous}
                  onUpdateAutonomousInterval={handleUpdateAutonomousInterval}
                  onAddCustomTopic={handleAddCustomTopic}
                  onRemoveCustomTopic={handleRemoveCustomTopic}
                  onRunAutonomousNow={handleRunAutonomousNow}
                  onDiscoverDatasetsNow={handleDiscoverDatasetsNow}
                  selfTrainStatus={selfTrainStatus}
                  onToggleSelfTrain={handleToggleSelfTrain}
                  onUpdateSelfTrainInterval={handleUpdateSelfTrainInterval}
                  onRunSelfTrainNow={handleRunSelfTrainNow}
                  onDeleteSelfLesson={handleDeleteSelfLesson}
                />
              )}
              {desktopTab === 'memory' && (
                <MemoryPanel
                  settings={settings}
                  memories={memories}
                  onOpenWebLearner={handleOpenWebLearner}
                  onUpdateSettings={handleUpdateSettings}
                  onSelectPreset={handleSelectPreset}
                  onAddMemory={handleAddMemory}
                  onUpdateMemory={handleUpdateMemory}
                  onDeleteMemory={handleDeleteMemory}
                  onDeduplicateMemories={handleDeduplicateMemories}
                  onExportBackup={handleExportBackup}
                  onClearAllData={handleClearAllData}
                />
              )}
              {desktopTab === 'setup' && (
                <SetupPanel
                  companionName={settings.name || 'Aria'}
                  avatarMode={settings.avatarMode}
                  vrmFileName={vrmFileName}
                  modelProvider={settings.modelProvider || DEFAULT_MODEL_PROVIDERS.gemini}
                  onUpdateModelProvider={handleUpdateModelProvider}
                  onSelectVrmFile={handleSelectVrmFile}
                  onSetAvatarMode={handleToggleAvatarMode}
                />
              )}
              {desktopTab === 'developer' && (
                <DeveloperPanel companionName={settings.name || 'Aria'} />
              )}
            </aside>
          </div>
        ) : (
          /* Mobile single-pane thumb-ergonomic layout */
          <div className="flex h-full w-full flex-col">
            {mobileView === 'stage' && (
              <div className="min-h-0 flex-1">
                <CompanionStage
                  name={settings.name || 'Aria'}
                  portraitUrl={activePreset.portraitUrl}
                  avatarMode={settings.avatarMode}
                  mood={activeMood}
                  audioLevel={voice.audioLevel}
                  speechShape={voice.speechShape}
                  isListening={voice.isListening}
                  isSpeaking={voice.isSpeaking}
                  isThinking={isThinking}
                  isSynthesizing={voice.isSynthesizing}
                  latestReply={latestAssistantMessage?.text ?? ''}
                  interimTranscript={voice.interimTranscript}
                  vrmObjectUrl={vrmObjectUrl}
                  vrmFileName={vrmFileName}
                  onSelectVrmFile={handleSelectVrmFile}
                  onToggleMode={handleToggleAvatarMode}
                  onToggleMic={voice.toggleListening}
                  onStopSpeaking={voice.stopSpeaking}
                  onReplayLast={handleReplayLast}
                />
              </div>
            )}

            {mobileView === 'chat' && (
              <div className="min-h-0 flex-1 bg-[#0e1118]">
                <ChatPanel
                  companionName={settings.name || 'Aria'}
                  chatMode={chatMode}
                  studySubject={studySubject}
                  studyStyle={studyStyle}
                  techTopic={techTopic}
                  techStyle={techStyle}
                  messages={activeMessages}
                  isThinking={isThinking}
                  isListening={voice.isListening}
                  interimTranscript={voice.interimTranscript}
                  errorMessage={errorMessage}
                  voiceNotice={voice.voiceNotice}
                  onChangeMode={(mode) => {
                    setChatMode(mode);
                    setErrorMessage(null);
                  }}
                  onChangeSubject={setStudySubject}
                  onChangeStudyStyle={setStudyStyle}
                  onChangeTechTopic={setTechTopic}
                  onChangeTechStyle={setTechStyle}
                  onSend={(txt, imgs) => void handleSendMessage(txt, undefined, imgs)}
                  onToggleMic={voice.toggleListening}
                  onReplay={(txt, mood) => void voice.speak(txt, mood ?? activeMood)}
                  onClearChat={handleClearChat}
                />
              </div>
            )}

            {mobileView === 'studio' && (
              <div className="min-h-0 flex-1 bg-[#0e1118]">
                <StudioPanel companionName={settings.name || 'Aria'} />
              </div>
            )}

            {mobileView === 'news' && (
              <div className="min-h-0 flex-1 bg-[#0e1118]">
                <NewsPanel
                  companionName={settings.name || 'Aria'}
                  newsEnabled={settings.newsEnabled}
                  newsTopics={settings.newsTopics}
                  knowledgeNotes={knowledgeNotes}
                  mode={newsPanelMode}
                  onChangeMode={setNewsPanelMode}
                  onToggleNewsEnabled={(enabled) => handleUpdateSettings({newsEnabled: enabled})}
                  onTogglePreferredTopic={handleTogglePreferredTopic}
                  onDiscussStory={handleDiscussStory}
                  onSearchAsk={handleSearchAsk}
                  onSaveKnowledge={handleSaveKnowledge}
                  onToggleVerifyKnowledge={handleToggleVerifyKnowledge}
                  onDeleteKnowledge={handleDeleteKnowledge}
                  onAskKnowledge={handleAskKnowledge}
                  autonomousStatus={autonomousStatus}
                  onToggleAutonomous={handleToggleAutonomous}
                  onUpdateAutonomousInterval={handleUpdateAutonomousInterval}
                  onAddCustomTopic={handleAddCustomTopic}
                  onRemoveCustomTopic={handleRemoveCustomTopic}
                  onRunAutonomousNow={handleRunAutonomousNow}
                  onDiscoverDatasetsNow={handleDiscoverDatasetsNow}
                  selfTrainStatus={selfTrainStatus}
                  onToggleSelfTrain={handleToggleSelfTrain}
                  onUpdateSelfTrainInterval={handleUpdateSelfTrainInterval}
                  onRunSelfTrainNow={handleRunSelfTrainNow}
                  onDeleteSelfLesson={handleDeleteSelfLesson}
                />
              </div>
            )}

            {mobileView === 'memory' && (
              <div className="min-h-0 flex-1 bg-[#0e1118]">
                <MemoryPanel
                  settings={settings}
                  memories={memories}
                  onOpenWebLearner={handleOpenWebLearner}
                  onUpdateSettings={handleUpdateSettings}
                  onSelectPreset={handleSelectPreset}
                  onAddMemory={handleAddMemory}
                  onUpdateMemory={handleUpdateMemory}
                  onDeleteMemory={handleDeleteMemory}
                  onDeduplicateMemories={handleDeduplicateMemories}
                  onExportBackup={handleExportBackup}
                  onClearAllData={handleClearAllData}
                />
              </div>
            )}

            {mobileView === 'setup' && (
              <div className="min-h-0 flex-1 bg-[#0e1118]">
                <SetupPanel
                  companionName={settings.name || 'Aria'}
                  avatarMode={settings.avatarMode}
                  vrmFileName={vrmFileName}
                  modelProvider={settings.modelProvider || DEFAULT_MODEL_PROVIDERS.gemini}
                  onUpdateModelProvider={handleUpdateModelProvider}
                  onSelectVrmFile={handleSelectVrmFile}
                  onSetAvatarMode={handleToggleAvatarMode}
                />
              </div>
            )}

            {mobileView === 'developer' && (
              <div className="min-h-0 flex-1 bg-[#0e1118]">
                <DeveloperPanel companionName={settings.name || 'Aria'} />
              </div>
            )}
          </div>
        )}
      </main>

      {/* Mobile bottom thumb-zone tab bar */}
      <nav
        aria-label="Primary mobile navigation"
        className="grid shrink-0 grid-cols-7 border-t border-white/[0.08] bg-[#0c0f15]/95 pb-safe backdrop-blur-md lg:hidden"
      >
        {(
          [
            {id: 'stage', label: 'Stage', Icon: Eye},
            {id: 'chat', label: 'Chat', Icon: MessageSquare},
            {id: 'studio', label: 'Studio', Icon: Palette},
            {id: 'news', label: 'Learn', Icon: Newspaper},
            {id: 'memory', label: 'Memory', Icon: Brain},
            {id: 'setup', label: 'Setup', Icon: Smartphone},
            {id: 'developer', label: 'Dev', Icon: Code2},
          ] as const
        ).map(({id, label, Icon}) => {
          const active = mobileView === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setMobileView(id)}
              className={`flex min-h-[54px] flex-col items-center justify-center gap-1 transition ${
                active ? 'text-[#e2a66e]' : 'text-[#8d93a1] hover:text-[#d8dce5]'
              }`}
            >
              <Icon className="h-[18px] w-[18px]" />
              <span className="text-[10px] font-medium whitespace-nowrap">{label}</span>
            </button>
          );
        })}
      </nav>

      {/* One-click Phone QR Modal */}
      {qrOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Open on phone QR code"
          onClick={() => setQrOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl border border-white/10 bg-[#141822] p-6 text-center"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-xl font-medium text-[#f3f1ec]">
                Open on your phone
              </h2>
              <button
                type="button"
                onClick={() => setQrOpen(false)}
                aria-label="Close QR code"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-[#9da3b0] transition hover:bg-white/5 hover:text-[#f3f1ec]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-[#9da3b0]">
              {qrTarget === 'live'
                ? 'Opens the latest live version right away — no publishing or billing needed. Sign in with the same Google account on your phone.'
                : `Point your phone camera at the code below to launch the shared copy of ${settings.name || 'Aria'}.`}
            </p>
            <div className="mt-4 grid grid-cols-2 gap-1 rounded-xl border border-white/[0.08] bg-[#0e1118] p-1 text-xs font-medium">
              <button
                type="button"
                onClick={() => {
                  setQrTarget('live');
                  setQrCopied(false);
                }}
                className={`min-h-[34px] rounded-lg transition ${
                  qrTarget === 'live'
                    ? 'bg-[#e2a66e] text-[#14100b] font-semibold'
                    : 'text-[#9da3b0] hover:text-[#f3f1ec]'
                }`}
              >
                Live (latest)
              </button>
              <button
                type="button"
                onClick={() => {
                  setQrTarget('shared');
                  setQrCopied(false);
                }}
                className={`min-h-[34px] rounded-lg transition ${
                  qrTarget === 'shared'
                    ? 'bg-[#e2a66e] text-[#14100b] font-semibold'
                    : 'text-[#9da3b0] hover:text-[#f3f1ec]'
                }`}
              >
                Shared link
              </button>
            </div>
            <div className="mx-auto mt-4 inline-flex rounded-2xl bg-[#f3f1ec] p-4">
              <QRCodeSVG
                value={mobileUrl}
                size={210}
                level="M"
                marginSize={1}
                bgColor="#f3f1ec"
                fgColor="#0b0d12"
              />
            </div>
            <p className="mt-4 break-all font-mono text-[11px] text-[#9da3b0]">{mobileUrl}</p>
            <button
              type="button"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(mobileUrl);
                  setQrCopied(true);
                  window.setTimeout(() => setQrCopied(false), 2000);
                } catch {
                  setQrCopied(false);
                }
              }}
              className="mt-4 inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-[#e2a66e] px-4 text-sm font-semibold text-[#14100b] transition hover:bg-[#eab582]"
            >
              {qrCopied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
              {qrCopied ? 'Link copied' : 'Copy link'}
            </button>
          </div>
        </div>
      )}

      {/* Offline indicator banner */}
      {!isOnline && (
        <div
          role="status"
          className="fixed bottom-16 left-4 z-50 rounded-lg border border-amber-400/30 bg-[#1d1712] px-3.5 py-2 text-xs font-medium text-[#f5d5aa] lg:bottom-4"
        >
          Offline — Local memories and saved chats remain available.
        </div>
      )}
    </div>
  );
}
