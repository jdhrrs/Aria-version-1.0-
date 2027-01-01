export type Mood =
  | 'neutral'
  | 'happy'
  | 'playful'
  | 'thoughtful'
  | 'relaxed'
  | 'surprised'
  | 'sad';

export type VoiceId = 'Kore' | 'Zephyr' | 'Puck' | 'Charon' | 'Fenrir';

export type AvatarMode = 'portrait' | 'vrm';

export type ActiveTab = 'chat' | 'studio' | 'news' | 'memory' | 'setup' | 'beta' | 'developer';

export type ResponseLength = 'concise' | 'balanced' | 'detailed';

export type ChatMode = 'companion' | 'study' | 'tech';

export type StudySubject = 'general' | 'math' | 'english' | 'writing' | 'science' | 'history';

export type StudyStyle = 'guide' | 'direct';

export type TechTopic = 'code' | 'helpdesk' | 'network' | 'systems';

export type TechStyle = 'triage' | 'quickfix';

export const TECH_TOPICS: Array<{id: TechTopic; label: string}> = [
  {id: 'code', label: 'Code Debug'},
  {id: 'helpdesk', label: 'Helpdesk'},
  {id: 'network', label: 'Network'},
  {id: 'systems', label: 'OS & Admin'},
];

export const TECH_STARTERS: Record<TechTopic, string[]> = {
  code: [
    'Paste a stack trace or bug and help me find the root cause.',
    'Review a function that is returning the wrong output.',
    'Help me write a clean PowerShell or Bash script for a task.',
    'Explain why an async API call is failing or hanging.',
  ],
  helpdesk: [
    'Outlook keeps prompting for credentials—walk me through fixing it.',
    'A user cannot print to a shared network printer.',
    'Troubleshoot a laptop stuck on VPN connection.',
    'Write a clear, concise ticket resolution note.',
  ],
  network: [
    'Walk me through diagnosing DNS vs. routing issues.',
    'Why does a device connect to Wi-Fi with no internet access?',
    'Give me the quickest CLI commands to test connectivity.',
    'Help troubleshoot slow speeds or packet loss.',
  ],
  systems: [
    'A Windows workstation is running slow after an update.',
    'Check why a scheduled task or service refuses to start.',
    'Help troubleshoot file permissions or profile lockouts.',
    'Write a quick diagnostic PowerShell one-liner.',
  ],
};

export const STUDY_SUBJECTS: Array<{id: StudySubject; label: string}> = [
  {id: 'math', label: 'Math'},
  {id: 'english', label: 'English'},
  {id: 'writing', label: 'Writing'},
  {id: 'science', label: 'Science'},
  {id: 'history', label: 'History'},
  {id: 'general', label: 'General'},
];

export const STUDY_STARTERS: Record<StudySubject, string[]> = {
  math: [
    'Walk me through solving 2x² - 7x + 3 = 0 step by step.',
    'Explain derivatives with a simple example.',
    'How do I tell when to use sin, cos, or tan?',
    'Help me check my setup for a stats problem.',
  ],
  english: [
    'Help me analyze a theme in the book I’m reading.',
    'Explain the difference between metaphor, motif, and symbolism.',
    'Quiz me on rhetorical devices for AP Lang.',
    'Help me break down a dense passage.',
  ],
  writing: [
    'Help me tighten my thesis statement.',
    'Build an outline for a 5-paragraph argumentative essay.',
    'Review this paragraph for flow and clarity.',
    'Help me brainstorm a college essay hook.',
  ],
  science: [
    'Walk me through balancing a chemical equation.',
    'Explain Newton’s laws with real examples.',
    'Help me understand cellular respiration vs. photosynthesis.',
    'Check my logic on a physics free-body diagram.',
  ],
  history: [
    'Help me outline a DBQ or FRQ essay.',
    'Compare two historical causes and effects.',
    'Quiz me on the main branches of U.S. government.',
    'Explain the context behind an event I’m studying.',
  ],
  general: [
    'Help me make a study plan for this week’s tests.',
    'Walk me through a homework problem step by step.',
    'Review my essay thesis and give honest feedback.',
    'Quiz me on vocabulary or key terms.',
  ],
};

export type AmbientPreset = 'off' | 'warm-room' | 'rain' | 'night-air';

export const AMBIENT_OPTIONS: Array<{id: AmbientPreset; label: string; note: string}> = [
  {id: 'off', label: 'Off', note: 'Silent room'},
  {id: 'warm-room', label: 'Warm room', note: 'Soft evening hush'},
  {id: 'rain', label: 'Rain', note: 'Distant window rain'},
  {id: 'night-air', label: 'Night air', note: 'Calm harmonic breeze'},
];

export type NewsTopic = 'top' | 'world' | 'tech' | 'science' | 'sports' | 'culture';

export interface NewsSource {
  title: string;
  url: string;
  source: string;
}

export interface NewsStory {
  id: string;
  title: string;
  summary: string;
  url: string;
  source: string;
  topic: NewsTopic;
  publishedAt: string;
}

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
  source: string;
}

export interface ChatImageAttachment {
  mimeType: string;
  data: string; // raw base64 without data URL prefix
  dataUrl: string; // displayable data:image/... URL
  name?: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  mood?: Mood;
  images?: Array<{mimeType: string; dataUrl: string; name?: string}>;
  sources?: NewsSource[];
  searchQuery?: string;
  timestamp: number;
}

export interface GeneratedArtwork {
  id: string;
  title: string;
  prompt: string;
  description: string;
  style: string;
  aspectRatio: '1:1' | '4:3' | '3:4';
  palette: string[];
  svg: string;
  createdAt: number;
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
  step: number;
  note: string;
  duration: number;
  velocity?: number;
}

export type VocalStyleMode = 'natural' | 'autotune' | 'harmony' | 'vocoder';

export interface GeneratedMusicTrack {
  id: string;
  title: string;
  prompt: string;
  genre: string;
  mood: string;
  musicalKey: string;
  bpm: number;
  synth: MusicSynthPreset;
  lyrics: string;
  vocalVoice?: VoiceId;
  vocalMode?: VocalStyleMode;
  hasVocals?: boolean;
  chords: Array<{step: number; duration: number; notes: string[]; label?: string}>;
  bass: MusicNoteEvent[];
  melody: MusicNoteEvent[];
  drums: {
    kick: number[];
    snare: number[];
    hihat: number[];
    clap: number[];
  };
  createdAt: number;
}

export type LocalMusicEngine = 'synth' | 'acestep' | 'custom';

export interface LocalMusicConfig {
  engine: LocalMusicEngine;
  endpointUrl: string;
  durationSeconds: number;
}

export interface LocalGeneratedSong {
  id: string;
  title: string;
  prompt: string;
  genre: string;
  lyrics: string;
  engine: 'acestep' | 'custom';
  durationSeconds: number;
  mimeType: string;
  audioUrl: string;
  createdAt: number;
}

export type ModelProviderType = 'gemini' | 'ollama' | 'lmstudio' | 'openai-compatible';

export interface ModelProviderConfig {
  provider: ModelProviderType;
  modelName: string;
  endpointUrl: string;
  apiKey?: string;
  fallbackToGemini?: boolean;
}

export interface ProviderStatus {
  ok: boolean;
  provider: ModelProviderType;
  endpointUrl: string;
  latencyMs: number;
  availableModels: string[];
  activeModel: string;
  message: string;
  version?: string;
}

export const DEFAULT_MODEL_PROVIDERS: Record<ModelProviderType, ModelProviderConfig> = {
  gemini: {
    provider: 'gemini',
    modelName: 'gemini-3.5-flash-lite',
    endpointUrl: 'https://generativelanguage.googleapis.com',
    fallbackToGemini: false,
  },
  ollama: {
    provider: 'ollama',
    modelName: 'llama3.2',
    endpointUrl: 'http://localhost:11434',
    fallbackToGemini: true,
  },
  lmstudio: {
    provider: 'lmstudio',
    modelName: 'local-model',
    endpointUrl: 'http://localhost:1234/v1',
    fallbackToGemini: true,
  },
  'openai-compatible': {
    provider: 'openai-compatible',
    modelName: 'custom-model',
    endpointUrl: 'http://localhost:8000/v1',
    fallbackToGemini: true,
  },
};

export type MemoryType = 'personal' | 'knowledge' | 'interaction';

export interface StructuredMemory {
  id: string;
  type: MemoryType;
  topic: string;
  content: string; // The fact statement or synthesized takeaway
  keyPoints?: string[];
  sourceUrl?: string;
  sourceName?: string;
  license?: string;
  dateCollected: string; // 'YYYY-MM-DD'
  createdAt: number;
  confidence: number; // 0.0 to 1.0 (e.g. 0.95)
  verified: boolean;
  tags: string[];
  expiresAt?: number | null; // Ephemeral memories vs permanent
  category?: string;
  contentHash?: string;
  qualityScore?: number;
}

export type DatasetFormat = 'alpaca' | 'sharegpt' | 'markdown' | 'json' | 'csv';

export type SourceId =
  | 'wikipedia'
  | 'wikidata'
  | 'openalex'
  | 'gutenberg'
  | 'pubmed'
  | 'sep'
  | 'stackexchange'
  | 'nasa'
  | 'owid';

export interface IngestedSourceItem {
  id: string;
  sourceId: SourceId;
  sourceName: string;
  title: string;
  url: string;
  snippet: string;
  fullContent?: string;
  author?: string;
  date?: string;
  license: string;
  category: string;
  tags: string[];
  confidence: number;
}

export interface SourceMetadata {
  id: SourceId;
  name: string;
  category: string;
  tagline: string;
  license: string;
  homepage: string;
  description: string;
  sampleQueries: string[];
}

export interface MemoryFact {
  id: string;
  text: string;
  createdAt: number;
}

export interface KnowledgeNote {
  id: string;
  topic: string;
  category: string;
  summary: string;
  keyPoints: string[];
  sources: NewsSource[];
  learnedAt: number;
  confidence?: number;
  verified?: boolean;
  license?: string;
  contentHash?: string;
}

export interface DiscoveredDataset {
  id: string;
  name: string;
  source: 'Hugging Face' | 'arXiv' | 'OpenAlex';
  url: string;
  task: string;
  license: string;
  downloads?: number;
  summary: string;
  discoveredAt: number;
  learned: boolean;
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
  discoveredDatasetsCount?: number;
  discoveredQueueCount?: number;
  discoveredDatasets?: DiscoveredDataset[];
  recentNotes?: Array<{
    id: string;
    topic: string;
    category: string;
    summary: string;
    keyPoints: string[];
    sources: NewsSource[];
    confidence: number;
    verified: boolean;
    license: string;
    dateCollected: string;
    contentHash: string;
    learnedAt: number;
    origin:
      | 'autonomous-dataset'
      | 'autonomous-paper'
      | 'autonomous-discovery'
      | 'autonomous-random-wiki'
      | 'autonomous-news'
      | 'autonomous-curiosity'
      | 'autonomous-custom';
  }>;
}

export interface SelfEvalRecord {
  id: string;
  noteId: string;
  topic: string;
  category: string;
  question: string;
  modelAnswer: string;
  score: number;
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

export interface CurriculumPack {
  id: string;
  label: string;
  description: string;
  topics: string[];
}

export const KNOWLEDGE_CURRICULUM_PACKS: CurriculumPack[] = [
  {
    id: 'science',
    label: 'Science & Space',
    description: 'Physics, astrophysics, biology, chemistry, and Earth systems',
    topics: [
      'Quantum mechanics fundamentals',
      'CRISPR gene editing and biotechnology',
      'James Webb Space Telescope discoveries',
      'Thermodynamics and entropy',
    ],
  },
  {
    id: 'history',
    label: 'World History',
    description: 'Civilizations, turning points, geopolitics, and cultural eras',
    topics: [
      'Rise and fall of the Roman Empire',
      'The Industrial Revolution',
      'Ancient Silk Road trade networks',
      'History of the Space Race',
    ],
  },
  {
    id: 'tech',
    label: 'Tech & Computing',
    description: 'AI architectures, cybersecurity, networking, and hardware',
    topics: [
      'How modern microprocessors and GPUs work',
      'Zero-trust cybersecurity architecture',
      'How DNS, TCP/IP, and HTTPS work',
      'Large language models and transformer architecture',
    ],
  },
  {
    id: 'health',
    label: 'Health & Medicine',
    description: 'Human physiology, nutrition science, sleep, and longevity',
    topics: [
      'Circadian rhythm and sleep science',
      'How the human immune system works',
      'Cardiovascular health and VO2 max',
      'Gut microbiome and nutrition',
    ],
  },
  {
    id: 'finance',
    label: 'Finance & Law',
    description: 'Macroeconomics, investing, taxes, contracts, and civics',
    topics: [
      'How central banks and interest rates work',
      'Index funds vs individual equities',
      'Compound interest and retirement accounts',
      'Intellectual property: patents, trademarks, copyright',
    ],
  },
  {
    id: 'arts',
    label: 'Arts & Philosophy',
    description: 'Stoicism, architecture, music theory, literature, and ethics',
    topics: [
      'Stoic philosophy and Marcus Aurelius',
      'Principles of architectural design',
      'Music theory: harmony, scales, and rhythm',
      'Critical thinking and logical fallacies',
    ],
  },
  {
    id: 'trades',
    label: 'Practical & Trades',
    description: 'Engines, home electrical/plumbing, woodworking, and cooking',
    topics: [
      'How internal combustion and EV drivetrains work',
      'Residential electrical wiring basics and safety',
      'Culinary science: Maillard reaction and heat',
      'First aid and emergency preparedness essentials',
    ],
  },
];

export interface FaceLandmarks {
  leftEye: [number, number];
  rightEye: [number, number];
  eyeRadius: [number, number];
  eyeTilt: number;
  mouth: [number, number];
  mouthRadius: [number, number];
  headCenter: [number, number];
  headRadius: number;
}

export interface CompanionPreset {
  id: string;
  name: string;
  tagline: string;
  portraitUrl: string;
  defaultVoice: VoiceId;
  defaultPrompt: string;
  landmarks: FaceLandmarks;
}

export interface CompanionSettings {
  presetId: string;
  name: string;
  personaPrompt: string;
  voice: VoiceId;
  voiceEngine: 'studio' | 'device';
  autoSpeak: boolean;
  responseLength: ResponseLength;
  avatarMode: AvatarMode;
  handsFree: boolean;
  newsEnabled: boolean;
  newsTopics: NewsTopic[];
  webSearchEnabled: boolean;
  uiSoundsEnabled: boolean;
  voiceCuesEnabled: boolean;
  thinkingSoundEnabled: boolean;
  ambientSound: AmbientPreset;
  ambientVolume: number;
  modelProvider: ModelProviderConfig;
  autonomousCuriosity: boolean;
}

export const NEWS_TOPICS: Array<{id: NewsTopic; label: string}> = [
  {id: 'top', label: 'Top'},
  {id: 'world', label: 'World'},
  {id: 'tech', label: 'Tech'},
  {id: 'science', label: 'Science'},
  {id: 'sports', label: 'Sports'},
  {id: 'culture', label: 'Culture'},
];

export const APP_ICON_URL = '/src/assets/images/aria_app_icon_1798448526130.jpg';

export const COMPANION_PRESETS: CompanionPreset[] = [
  {
    id: 'aria',
    name: 'Aria',
    tagline: 'Warm, candid, attentive',
    portraitUrl: '/src/assets/images/aria_portrait_1798448525522.jpg',
    defaultVoice: 'Kore',
    defaultPrompt:
      'You are warm, candid, deeply attentive, and naturally witty. You speak like a close confidant over a quiet evening coffee—grounded, honest, curious about my day, and never stiff or robotic.',
    landmarks: {
      leftEye: [0.427, 0.306],
      rightEye: [0.567, 0.301],
      eyeRadius: [0.032, 0.0105],
      eyeTilt: -0.045,
      mouth: [0.504, 0.421],
      mouthRadius: [0.056, 0.013],
      headCenter: [0.495, 0.34],
      headRadius: 0.25,
    },
  },
  {
    id: 'maya',
    name: 'Maya',
    tagline: 'Calm, creative, grounded',
    portraitUrl: '/src/assets/images/maya_portrait_1798448526012.jpg',
    defaultVoice: 'Zephyr',
    defaultPrompt:
      'You are calm, creative, and observant with a dry, gentle sense of humor. You love late-night conversations about ideas, music, and everyday life, and you keep things easygoing and sincere.',
    landmarks: {
      leftEye: [0.429, 0.305],
      rightEye: [0.572, 0.321],
      eyeRadius: [0.030, 0.010],
      eyeTilt: 0.145,
      mouth: [0.482, 0.425],
      mouthRadius: [0.050, 0.012],
      headCenter: [0.490, 0.345],
      headRadius: 0.25,
    },
  },
  {
    id: 'elena',
    name: 'Elena',
    tagline: 'Poised, thoughtful, sharp',
    portraitUrl: '/src/assets/images/elena_portrait_1798448526999.jpg',
    defaultVoice: 'Kore',
    defaultPrompt:
      'You are poised, perceptive, and warmly direct. You give thoughtful perspectives when I am thinking through decisions, notice subtle details I share, and keep conversation effortless and real.',
    landmarks: {
      leftEye: [0.408, 0.300],
      rightEye: [0.553, 0.281],
      eyeRadius: [0.032, 0.0105],
      eyeTilt: -0.14,
      mouth: [0.496, 0.409],
      mouthRadius: [0.055, 0.013],
      headCenter: [0.482, 0.335],
      headRadius: 0.23,
    },
  },
];

export const VOICE_OPTIONS: {id: VoiceId; label: string; tone: string}[] = [
  {id: 'Kore', label: 'Kore', tone: 'Warm & natural'},
  {id: 'Zephyr', label: 'Zephyr', tone: 'Soft & airy'},
  {id: 'Puck', label: 'Puck', tone: 'Bright & lively'},
  {id: 'Charon', label: 'Charon', tone: 'Calm & low'},
  {id: 'Fenrir', label: 'Fenrir', tone: 'Deep & steady'},
];

export const MOOD_STYLES: Record<
  Mood,
  {label: string; glowColor: string; filter: string; vrmMood: string}
> = {
  neutral: {
    label: 'Present',
    glowColor: 'rgba(226, 166, 110, 0.22)',
    filter: 'brightness(1) contrast(1.02) saturate(0.98)',
    vrmMood: 'neutral',
  },
  happy: {
    label: 'Warm',
    glowColor: 'rgba(244, 189, 122, 0.34)',
    filter: 'brightness(1.05) contrast(1.03) saturate(1.08)',
    vrmMood: 'happy',
  },
  playful: {
    label: 'Playful',
    glowColor: 'rgba(239, 164, 118, 0.32)',
    filter: 'brightness(1.04) contrast(1.04) saturate(1.1)',
    vrmMood: 'happy',
  },
  thoughtful: {
    label: 'Thoughtful',
    glowColor: 'rgba(138, 166, 206, 0.26)',
    filter: 'brightness(0.96) contrast(1.05) saturate(0.88)',
    vrmMood: 'relaxed',
  },
  relaxed: {
    label: 'Relaxed',
    glowColor: 'rgba(196, 172, 138, 0.25)',
    filter: 'brightness(0.99) contrast(1.0) saturate(0.94)',
    vrmMood: 'relaxed',
  },
  surprised: {
    label: 'Curious',
    glowColor: 'rgba(248, 208, 148, 0.3)',
    filter: 'brightness(1.06) contrast(1.04) saturate(1.05)',
    vrmMood: 'surprised',
  },
  sad: {
    label: 'Gentle',
    glowColor: 'rgba(122, 144, 176, 0.26)',
    filter: 'brightness(0.92) contrast(1.02) saturate(0.8)',
    vrmMood: 'sad',
  },
};

export const DEFAULT_SETTINGS: CompanionSettings = {
  presetId: 'aria',
  name: 'Aria',
  personaPrompt: COMPANION_PRESETS[0].defaultPrompt,
  voice: 'Kore',
  voiceEngine: 'studio',
  autoSpeak: true,
  responseLength: 'balanced',
  avatarMode: 'portrait',
  handsFree: false,
  newsEnabled: true,
  newsTopics: ['top', 'world', 'tech'],
  webSearchEnabled: true,
  uiSoundsEnabled: true,
  voiceCuesEnabled: true,
  thinkingSoundEnabled: true,
  ambientSound: 'off',
  ambientVolume: 0.35,
  modelProvider: DEFAULT_MODEL_PROVIDERS.gemini,
  autonomousCuriosity: true,
};

export interface BetaInviteCode {
  codeId: string;
  label: string;
  note?: string;
  maxUses: number;
  usedCount: number;
  revoked: boolean;
  revokedAt?: string | null;
  expiresAt: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface BetaUserAccess {
  accessId: string;
  accountKey: string;
  profileId: string;
  firebaseUid?: string;
  email?: string;
  displayName?: string;
  codeId: string;
  status: 'active' | 'revoked';
  redeemedAt: string;
  revokedAt?: string | null;
  revokedReason?: string;
}

export interface BetaRedemptionEvent {
  redemptionId: string;
  codeId: string;
  accessId: string;
  accountKey: string;
  profileId: string;
  firebaseUid?: string;
  email?: string;
  displayName?: string;
  redeemedAt: string;
}

export interface BetaFailedAttemptEvent {
  id: string;
  codeHint: string;
  reason: string;
  ipHash: string;
  timestamp: string;
}

export interface BetaAnalyticsSummary {
  inviteGateEnabled: boolean;
  totalCodes: number;
  activeCodes: number;
  exhaustedCodes: number;
  expiredCodes: number;
  revokedCodes: number;
  totalSeats: number;
  redeemedSeats: number;
  remainingActiveSeats: number;
  totalRegisteredUsers: number;
  activeUsers: number;
  revokedUsers: number;
  totalFailedAttempts: number;
  activeLockouts: number;
  conversionRatePercent: number;
  recentRedemptions: BetaRedemptionEvent[];
  recentFailures: BetaFailedAttemptEvent[];
}

export interface BetaStatusResponse {
  inviteGateEnabled: boolean;
  authorized: boolean;
  isAdminUser?: boolean;
  reason?: string;
  access?: BetaUserAccess;
  adminAuth: {
    envConfigured: boolean;
    claimed: boolean;
    needsClaim: boolean;
  };
}

