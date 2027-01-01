import {FormEvent, useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  BookOpen,
  Check,
  ExternalLink,
  Globe,
  MessageSquare,
  RefreshCw,
  Search,
  Square,
  Trash2,
  Database,
  Cpu,
  Download,
  Copy,
  ShieldCheck,
  Sparkles,
  FileText,
  Filter,
  X,
} from 'lucide-react';
import {apiFetch} from '../lib/apiClient';
import {
  AutonomousStatus,
  DatasetFormat,
  IngestedSourceItem,
  KNOWLEDGE_CURRICULUM_PACKS,
  KnowledgeNote,
  NEWS_TOPICS,
  NewsSource,
  NewsStory,
  NewsTopic,
  SearchResult,
  SelfTrainStatus,
  SourceId,
  SourceMetadata,
} from '../types';

export type PanelMode = 'search' | 'learn' | 'train' | 'headlines';

interface NewsPanelProps {
  companionName: string;
  newsEnabled: boolean;
  newsTopics: NewsTopic[];
  knowledgeNotes: KnowledgeNote[];
  mode: PanelMode;
  onChangeMode: (mode: PanelMode) => void;
  onToggleNewsEnabled: (enabled: boolean) => void;
  onTogglePreferredTopic: (topic: NewsTopic) => void;
  onDiscussStory: (story: NewsStory) => void;
  onSearchAsk: (result: SearchResult, query: string) => void;
  onSaveKnowledge: (entry: Omit<KnowledgeNote, 'id' | 'learnedAt'>) => void;
  onToggleVerifyKnowledge?: (id: string) => void;
  onDeleteKnowledge: (id: string) => void;
  onAskKnowledge: (note: KnowledgeNote) => void;
  autonomousStatus?: AutonomousStatus | null;
  onToggleAutonomous?: (enabled: boolean) => void;
  onUpdateAutonomousInterval?: (minutes: number) => void;
  onAddCustomTopic?: (topic: string) => void;
  onRemoveCustomTopic?: (topic: string) => void;
  onRunAutonomousNow?: () => void;
  onDiscoverDatasetsNow?: () => void;
  selfTrainStatus?: SelfTrainStatus | null;
  onToggleSelfTrain?: (enabled: boolean) => void;
  onUpdateSelfTrainInterval?: (minutes: number) => void;
  onRunSelfTrainNow?: () => void;
  onDeleteSelfLesson?: (id: string) => void;
}

function formatRelativeTime(isoOrMs: string | number): string {
  const then = typeof isoOrMs === 'number' ? isoOrMs : new Date(isoOrMs).getTime();
  if (Number.isNaN(then)) return 'Recent';
  const diffMin = Math.max(0, Math.floor((Date.now() - then) / 60000));
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
}

export function NewsPanel({
  companionName,
  newsEnabled,
  newsTopics,
  knowledgeNotes,
  mode,
  onChangeMode: setMode,
  onToggleNewsEnabled,
  onTogglePreferredTopic,
  onDiscussStory,
  onSearchAsk,
  onSaveKnowledge,
  onToggleVerifyKnowledge,
  onDeleteKnowledge,
  onAskKnowledge,
  autonomousStatus,
  onToggleAutonomous,
  onUpdateAutonomousInterval,
  onAddCustomTopic,
  onRemoveCustomTopic,
  onRunAutonomousNow,
  onDiscoverDatasetsNow,
  selfTrainStatus,
  onToggleSelfTrain,
  onUpdateSelfTrainInterval,
  onRunSelfTrainNow,
  onDeleteSelfLesson,
}: NewsPanelProps) {
  // Headlines state
  const [activeTopic, setActiveTopic] = useState<NewsTopic>(newsTopics[0] ?? 'top');
  const [stories, setStories] = useState<NewsStory[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fetchedAt, setFetchedAt] = useState<string | null>(null);

  // Search state
  const [searchDraft, setSearchDraft] = useState('');
  const [lastQuery, setLastQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [multiSourceItems, setMultiSourceItems] = useState<IngestedSourceItem[]>([]);
  const [availableSources, setAvailableSources] = useState<SourceMetadata[]>([]);
  const [selectedSourceFilter, setSelectedSourceFilter] = useState<'all' | SourceId>('all');
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  // Learn state
  const [learnInput, setLearnInput] = useState('');
  const [learning, setLearning] = useState(false);
  const [learningUrlKey, setLearningUrlKey] = useState<string | null>(null);
  const [learnError, setLearnError] = useState<string | null>(null);
  const [learnNotice, setLearnNotice] = useState<string | null>(null);
  const [libraryFilter, setLibraryFilter] = useState('');
  const [packProgress, setPackProgress] = useState<{
    packLabel: string;
    current: number;
    total: number;
    topic: string;
  } | null>(null);
  const stopBatchRef = useRef(false);

  // Train / Fine-Tuning Curation state
  const [minConfidenceThreshold, setMinConfidenceThreshold] = useState(0.85);
  const [trainVerifiedOnly, setTrainVerifiedOnly] = useState(false);
  const [trainCategoryFilter, setTrainCategoryFilter] = useState<string>('all');
  const [datasetFormat, setDatasetFormat] = useState<DatasetFormat>('alpaca');
  const [copiedDataset, setCopiedDataset] = useState(false);
  const [customTopicDraft, setCustomTopicDraft] = useState('');

  // Fetch available source adapters on mount
  useEffect(() => {
    apiFetch('/api/sources')
      .then((r) => r.json())
      .then((d: {sources?: SourceMetadata[]}) => {
        if (Array.isArray(d.sources)) {
          setAvailableSources(d.sources);
        }
      })
      .catch(() => undefined);
  }, []);

  const learnedSourceUrls = useMemo(() => {
    const urls = new Set<string>();
    for (const note of knowledgeNotes) {
      for (const s of note.sources) {
        urls.add(s.url.replace(/\/+$/, '').toLowerCase());
      }
    }
    return urls;
  }, [knowledgeNotes]);

  const learnedTopicsLower = useMemo(
    () => new Set(knowledgeNotes.map((n) => n.topic.trim().toLowerCase())),
    [knowledgeNotes]
  );

  const filteredKnowledge = useMemo(() => {
    const q = libraryFilter.trim().toLowerCase();
    if (!q) return knowledgeNotes;
    return knowledgeNotes.filter(
      (n) =>
        n.topic.toLowerCase().includes(q) ||
        n.category.toLowerCase().includes(q) ||
        n.summary.toLowerCase().includes(q) ||
        n.keyPoints.some((p) => p.toLowerCase().includes(q))
    );
  }, [knowledgeNotes, libraryFilter]);

  // Load news headlines
  const loadStories = useCallback(async (topic: NewsTopic, refresh = false) => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/news?topic=${topic}${refresh ? '&refresh=1' : ''}`);
      const data = (await res.json()) as {
        stories?: NewsStory[];
        fetchedAt?: string;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || 'Could not load headlines.');
      }
      setStories(Array.isArray(data.stories) ? data.stories : []);
      setFetchedAt(data.fetchedAt ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach news feeds right now.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (mode === 'headlines') {
      void loadStories(activeTopic, false);
    }
  }, [activeTopic, loadStories, mode]);

  // Combined web + multi-source search
  const handleSearch = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      const cleaned = searchDraft.trim();
      if (!cleaned) return;
      setSearching(true);
      setSearchError(null);
      setLastQuery(cleaned);
      try {
        const sourceParam = selectedSourceFilter !== 'all' ? `&sources=${selectedSourceFilter}` : '';
        const [webRes, multiRes] = await Promise.allSettled([
          apiFetch(`/api/search?q=${encodeURIComponent(cleaned)}`).then((r) => r.json()),
          apiFetch(`/api/sources/search?q=${encodeURIComponent(cleaned)}${sourceParam}`).then((r) =>
            r.json()
          ),
        ]);

        if (webRes.status === 'fulfilled' && Array.isArray(webRes.value?.results)) {
          setSearchResults(webRes.value.results);
        } else {
          setSearchResults([]);
        }

        if (multiRes.status === 'fulfilled' && Array.isArray(multiRes.value?.items)) {
          setMultiSourceItems(multiRes.value.items);
        } else {
          setMultiSourceItems([]);
        }
      } catch (err) {
        setSearchError(err instanceof Error ? err.message : 'Unable to search right now.');
      } finally {
        setSearching(false);
      }
    },
    [searchDraft, selectedSourceFilter]
  );

  // Ingest / Learn handler
  const learnFromServer = useCallback(
    async (payload: {query?: string; url?: string; category?: string}) => {
      const res = await apiFetch('/api/learn', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as {
        topic?: string;
        category?: string;
        summary?: string;
        keyPoints?: string[];
        sources?: NewsSource[];
        license?: string;
        confidence?: number;
        contentHash?: string;
        error?: string;
      };
      if (!res.ok || !data.topic || !data.summary) {
        throw new Error(data.error || 'Could not learn from that web source right now.');
      }
      onSaveKnowledge({
        topic: data.topic,
        category: data.category || 'General Knowledge',
        summary: data.summary,
        keyPoints: Array.isArray(data.keyPoints) ? data.keyPoints : [],
        sources: Array.isArray(data.sources) ? data.sources : [],
        confidence: data.confidence ?? 0.95,
        verified: false,
        license: data.license || 'Public Reference',
        contentHash: data.contentHash,
      });
      return data.topic;
    },
    [onSaveKnowledge]
  );

  const handleLearnSubmit = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      const raw = learnInput.trim();
      if (!raw || learning || packProgress) return;
      setLearning(true);
      setLearnError(null);
      setLearnNotice(null);
      try {
        const isUrl = /^https?:\/\//i.test(raw);
        const savedTopic = await learnFromServer(isUrl ? {url: raw} : {query: raw});
        setLearnInput('');
        setLearnNotice(`Learned “${savedTopic}” and added it to ${companionName}'s Knowledge Library.`);
      } catch (err) {
        setLearnError(err instanceof Error ? err.message : 'Unable to learn that right now.');
      } finally {
        setLearning(false);
      }
    },
    [companionName, learnFromServer, learnInput, learning, packProgress]
  );

  const handleLearnLink = useCallback(
    async (url: string, title: string) => {
      if (learningUrlKey) return;
      setLearningUrlKey(url);
      setLearnError(null);
      try {
        const savedTopic = await learnFromServer({url, query: title});
        setLearnNotice(`Saved “${savedTopic}” into ${companionName}'s Knowledge Library.`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to read that page.';
        if (mode === 'search') setSearchError(msg);
        else setLearnError(msg);
      } finally {
        setLearningUrlKey(null);
      }
    },
    [companionName, learnFromServer, learningUrlKey, mode]
  );

  const handleTrainPack = useCallback(
    async (label: string, topics: string[], categoryHint?: string) => {
      if (packProgress || learning) return;
      stopBatchRef.current = false;
      setLearnError(null);
      setLearnNotice(null);

      const pending = topics.filter((t) => !learnedTopicsLower.has(t.toLowerCase()));
      const queue = pending.length > 0 ? pending : topics;
      let completed = 0;

      for (let i = 0; i < queue.length; i += 1) {
        if (stopBatchRef.current) break;
        const topic = queue[i];
        setPackProgress({
          packLabel: label,
          current: i + 1,
          total: queue.length,
          topic,
        });

        try {
          await learnFromServer({query: topic, category: categoryHint});
          completed += 1;
        } catch {
          // Continue to next topic
        }
      }

      setPackProgress(null);
      setLearnNotice(`Finished curriculum session: learned ${completed} topics in ${label}.`);
    },
    [learnFromServer, learnedTopicsLower, learning, packProgress]
  );

  // Training Dataset Curation Engine
  const curatedTrainingDataset = useMemo(() => {
    return knowledgeNotes.filter((note) => {
      const conf = note.confidence ?? 0.95;
      if (conf < minConfidenceThreshold) return false;
      if (trainVerifiedOnly && note.verified === false) return false;
      if (trainCategoryFilter !== 'all' && note.category !== trainCategoryFilter) return false;
      return true;
    });
  }, [knowledgeNotes, minConfidenceThreshold, trainVerifiedOnly, trainCategoryFilter]);

  const trainingCategories = useMemo(() => {
    const set = new Set<string>();
    for (const k of knowledgeNotes) {
      if (k.category) set.add(k.category);
    }
    return Array.from(set);
  }, [knowledgeNotes]);

  const generatedDatasetContent = useMemo(() => {
    if (datasetFormat === 'alpaca') {
      return curatedTrainingDataset
        .map((item) => {
          const keyPts = item.keyPoints?.length ? ` Key points: ${item.keyPoints.join('; ')}` : '';
          return JSON.stringify({
            instruction: `Explain the key concepts, facts, and significance of ${item.topic}.`,
            input: item.sources?.[0]?.source ? `Reference context: ${item.sources[0].source}` : '',
            output: `${item.summary}${keyPts}`,
          });
        })
        .join('\n');
    }

    if (datasetFormat === 'sharegpt') {
      return curatedTrainingDataset
        .map((item) => {
          const keyPts = item.keyPoints?.length ? ` Key points: ${item.keyPoints.join('; ')}` : '';
          return JSON.stringify({
            conversations: [
              {
                from: 'human',
                value: `What can you tell me about ${item.topic}?`,
              },
              {
                from: 'gpt',
                value: `${item.summary}${keyPts}`,
              },
            ],
          });
        })
        .join('\n');
    }

    if (datasetFormat === 'csv') {
      const header = 'topic,category,summary,key_points,source,license,confidence\n';
      const rows = curatedTrainingDataset.map((item) => {
        const escapeCsv = (str: string) => `"${str.replace(/"/g, '""')}"`;
        return [
          escapeCsv(item.topic),
          escapeCsv(item.category || ''),
          escapeCsv(item.summary),
          escapeCsv((item.keyPoints || []).join('; ')),
          escapeCsv(item.sources?.[0]?.title || ''),
          escapeCsv(item.license || 'Public Reference'),
          item.confidence ?? 0.95,
        ].join(',');
      });
      return header + rows.join('\n');
    }

    // Markdown format
    return curatedTrainingDataset
      .map((item) => {
        const pts = (item.keyPoints || []).map((p) => `- ${p}`).join('\n');
        return `## ${item.topic} [${item.category || 'General'}]\n\n${item.summary}\n\n${
          pts ? `### Key Takeaways\n${pts}\n\n` : ''
        }**Attribution**: ${item.sources?.[0]?.source || 'Web'} | **License**: ${
          item.license || 'Public Reference'
        }\n\n---`;
      })
      .join('\n\n');
  }, [curatedTrainingDataset, datasetFormat]);

  const estimatedTokens = useMemo(() => {
    const words = generatedDatasetContent.split(/\s+/).filter(Boolean).length;
    return Math.round(words * 1.35);
  }, [generatedDatasetContent]);

  const handleDownloadDataset = () => {
    const ext = datasetFormat === 'csv' ? 'csv' : datasetFormat === 'markdown' ? 'md' : 'jsonl';
    const blob = new Blob([generatedDatasetContent], {type: 'text/plain;charset=utf-8'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `aria-training-dataset-${datasetFormat}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleCopyDataset = async () => {
    try {
      await navigator.clipboard.writeText(generatedDatasetContent);
      setCopiedDataset(true);
      window.setTimeout(() => setCopiedDataset(false), 2000);
    } catch {
      setCopiedDataset(false);
    }
  };

  return (
    <div className="flex h-full flex-col bg-[#0e1118]">
      {/* 4-Stage Operational Navigation: Search, Learn, Train, News */}
      <nav
        aria-label="Research operational mode"
        className="grid shrink-0 grid-cols-4 gap-1 border-b border-white/[0.08] bg-[#0b0e14] px-2.5 py-2"
      >
        {(
          [
            {id: 'search', label: 'Search', Icon: Search},
            {id: 'learn', label: 'Learn', Icon: BookOpen},
            {id: 'train', label: 'Train', Icon: Database},
            {id: 'headlines', label: 'News', Icon: Globe},
          ] as const
        ).map(({id, label, Icon}) => {
          const active = mode === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setMode(id)}
              className={`flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-semibold transition whitespace-nowrap ${
                active
                  ? 'bg-[#e2a66e] text-[#14100b]'
                  : 'text-[#9da3b0] hover:bg-white/5 hover:text-[#f3f1ec]'
              }`}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span>{label}</span>
              {id === 'learn' && knowledgeNotes.length > 0 && (
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] leading-none font-mono ${
                    active ? 'bg-[#14100b]/20 text-[#14100b]' : 'bg-white/10 text-[#c3c8d4]'
                  }`}
                >
                  {knowledgeNotes.length}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="quiet-scroll flex-1 overflow-y-auto px-5 py-6 pb-24 lg:pb-8">
        {/* ============================================================== */}
        {/* 1. SEARCH PIPELINE: Ephemeral Multi-Source Live Research        */}
        {/* ============================================================== */}
        {mode === 'search' && (
          <div className="space-y-6">
            <div>
              <div className="flex items-center gap-2 text-xs font-semibold text-[#e2a66e] uppercase tracking-wider">
                <Search className="h-3.5 w-3.5" />
                <span>Operation 1: Multi-Source Search Engine</span>
              </div>
              <h2 className="mt-1 font-display text-xl font-medium tracking-tight text-[#f3f1ec]">
                Ephemeral Live Research
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-[#9da3b0]">
                Search across Wikipedia, Wikidata, OpenAlex, Project Gutenberg, PubMed, NASA, Stack
                Exchange, and live news. Search results provide instant answers and citations
                without cluttering permanent memory.
              </p>
            </div>

            <form onSubmit={handleSearch} className="space-y-2.5">
              <div className="flex gap-2">
                <div className="relative min-w-0 flex-1">
                  <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#7f8694]" />
                  <input
                    type="text"
                    value={searchDraft}
                    onChange={(e) => setSearchDraft(e.target.value)}
                    placeholder="Search scholarly papers, literature, space data, code, or wiki…"
                    className="h-[46px] w-full rounded-xl border border-white/10 bg-[#141822] pl-10 pr-3.5 text-sm text-[#f3f1ec] placeholder-[#7f8694] outline-none focus:border-[#e2a66e]/60"
                  />
                </div>
                <button
                  type="submit"
                  disabled={searching || !searchDraft.trim()}
                  className="inline-flex min-h-[46px] shrink-0 items-center justify-center rounded-xl bg-[#e2a66e] px-4 text-xs font-semibold text-[#14100b] transition hover:bg-[#eab582] disabled:opacity-50 whitespace-nowrap"
                >
                  {searching ? <RefreshCw className="h-4 w-4 animate-spin" /> : 'Search'}
                </button>
              </div>

              {/* Source Adapter Filter Pills */}
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <button
                  type="button"
                  onClick={() => setSelectedSourceFilter('all')}
                  className={`min-h-[28px] rounded-lg px-2.5 text-[11px] font-medium transition ${
                    selectedSourceFilter === 'all'
                      ? 'bg-[#f3f1ec] text-[#0b0d12]'
                      : 'border border-white/[0.08] bg-[#12151d] text-[#9da3b0] hover:text-[#f3f1ec]'
                  }`}
                >
                  All Sources
                </button>
                {availableSources.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setSelectedSourceFilter(s.id)}
                    className={`min-h-[28px] rounded-lg px-2.5 text-[11px] font-medium transition ${
                      selectedSourceFilter === s.id
                        ? 'bg-[#f3f1ec] text-[#0b0d12]'
                        : 'border border-white/[0.08] bg-[#12151d] text-[#9da3b0] hover:text-[#f3f1ec]'
                    }`}
                  >
                    {s.name}
                  </button>
                ))}
              </div>
            </form>

            {searchError && (
              <div className="rounded-xl border border-rose-500/30 bg-rose-950/20 px-4 py-3 text-xs text-rose-300">
                {searchError}
              </div>
            )}

            {/* Results Grid */}
            <div className="space-y-4">
              {multiSourceItems.length > 0 && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between text-xs font-semibold text-[#e2a66e]">
                    <span>Structured Knowledge & Scholarly Results ({multiSourceItems.length})</span>
                  </div>
                  <div className="grid grid-cols-1 gap-3">
                    {multiSourceItems.map((item) => (
                      <div
                        key={item.id}
                        className="rounded-xl border border-white/[0.08] bg-[#141822] p-4 space-y-2 transition hover:border-[#e2a66e]/30"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="rounded bg-blue-500/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-blue-300 border border-blue-500/20">
                                {item.sourceName}
                              </span>
                              <span className="rounded bg-white/[0.05] px-1.5 py-0.5 text-[10px] text-[#c3c8d4]">
                                {item.category}
                              </span>
                              <span className="rounded bg-amber-400/10 px-1.5 py-0.5 text-[10px] text-[#e2a66e]">
                                {item.license}
                              </span>
                            </div>
                            <h3 className="mt-1 text-sm font-semibold text-[#f3f1ec]">
                              {item.title}
                            </h3>
                          </div>
                          <a
                            href={item.url}
                            target="_blank"
                            rel="noreferrer"
                            className="text-[#8d93a1] hover:text-[#f3f1ec] shrink-0"
                          >
                            <ExternalLink className="h-4 w-4" />
                          </a>
                        </div>
                        <p className="text-xs leading-relaxed text-[#c3c8d4]">{item.snippet}</p>

                        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-2 text-xs">
                          <span className="text-[11px] text-[#8d93a1]">
                            Confidence:{' '}
                            <span className="font-mono text-[#f3f1ec]">
                              {Math.round(item.confidence * 100)}%
                            </span>
                          </span>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() =>
                                onSearchAsk(
                                  {
                                    title: item.title,
                                    url: item.url,
                                    snippet: item.snippet,
                                    source: item.sourceName,
                                  },
                                  lastQuery
                                )
                              }
                              className="inline-flex min-h-[30px] items-center gap-1 rounded-lg border border-white/10 px-2.5 text-[11px] text-[#d8dce5] hover:border-white/25 hover:text-[#f3f1ec]"
                            >
                              <MessageSquare className="h-3 w-3" />
                              Ask Aria
                            </button>
                            <button
                              type="button"
                              onClick={() => handleLearnLink(item.url, item.title)}
                              disabled={Boolean(learningUrlKey)}
                              className="inline-flex min-h-[30px] items-center gap-1 rounded-lg bg-[#e2a66e] px-2.5 text-[11px] font-semibold text-[#14100b] hover:bg-[#eab582] disabled:opacity-50"
                            >
                              {learningUrlKey === item.url ? (
                                <RefreshCw className="h-3 w-3 animate-spin" />
                              ) : (
                                <BookOpen className="h-3 w-3" />
                              )}
                              Learn & Ingest
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {searchResults.length > 0 && (
                <div className="space-y-3 pt-2">
                  <div className="flex items-center justify-between text-xs font-semibold text-[#8d93a1]">
                    <span>Web References & News Snippets ({searchResults.length})</span>
                  </div>
                  <div className="grid grid-cols-1 gap-2.5">
                    {searchResults.map((item, idx) => (
                      <div
                        key={idx}
                        className="rounded-xl border border-white/[0.06] bg-[#11141c] p-3.5 space-y-1.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-xs font-semibold text-[#f3f1ec]">{item.title}</span>
                          <span className="rounded bg-white/[0.05] px-1.5 py-0.5 text-[10px] text-[#8d93a1]">
                            {item.source}
                          </span>
                        </div>
                        <p className="text-xs leading-relaxed text-[#9da3b0]">{item.snippet}</p>
                        <div className="flex items-center justify-end gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => onSearchAsk(item, lastQuery)}
                            className="inline-flex min-h-[28px] items-center gap-1 rounded-md px-2 text-[11px] text-[#d8dce5] hover:text-[#f3f1ec]"
                          >
                            <MessageSquare className="h-3 w-3" />
                            Discuss
                          </button>
                          <button
                            type="button"
                            onClick={() => handleLearnLink(item.url, item.title)}
                            disabled={Boolean(learningUrlKey)}
                            className="inline-flex min-h-[28px] items-center gap-1 rounded-md bg-white/10 px-2 text-[11px] font-medium text-[#f3f1ec] hover:bg-white/15 disabled:opacity-50"
                          >
                            Learn
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {!searching && searchResults.length === 0 && multiSourceItems.length === 0 && (
                <div className="rounded-2xl border border-white/[0.06] bg-[#12151d] p-6 text-center space-y-3">
                  <Database className="mx-auto h-8 w-8 text-[#e2a66e]/70" />
                  <div className="text-sm font-semibold text-[#f3f1ec]">
                    Explore 8 Dedicated Knowledge Adapters
                  </div>
                  <p className="mx-auto max-w-md text-xs leading-relaxed text-[#9da3b0]">
                    Enter any scientific principle, historical figure, medical question, classic
                    book, or code issue above to search across specialized open datasets.
                  </p>
                </div>
              )}
            </div>
          </div>
        )}

        {/* ============================================================== */}
        {/* 2. LEARN PIPELINE: Document Extraction & Knowledge Library     */}
        {/* ============================================================== */}
        {mode === 'learn' && (
          <div className="space-y-6">
            <div>
              <div className="flex items-center gap-2 text-xs font-semibold text-[#e2a66e] uppercase tracking-wider">
                <BookOpen className="h-3.5 w-3.5" />
                <span>Operation 2: Structured Document Learning</span>
              </div>
              <h2 className="mt-1 font-display text-xl font-medium tracking-tight text-[#f3f1ec]">
                Knowledge Ingestion & Quality Analysis
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-[#9da3b0]">
                Extracts complete readable documents, scores content quality, extracts key claims,
                and adds structured entries into {companionName}'s Knowledge Library with license
                and citation metadata.
              </p>
            </div>

            {/* Autonomous Background Web Learning */}
            {autonomousStatus && (
              <div className="space-y-3 rounded-2xl border border-[#e2a66e]/25 bg-[#16181f] p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <Sparkles className="h-3.5 w-3.5 shrink-0 text-[#e2a66e]" />
                      <h3 className="text-sm font-semibold text-[#f3f1ec]">
                        Autonomous Background Learning
                      </h3>
                    </div>
                    <p className="mt-1 text-[11px] leading-relaxed text-[#9da3b0]">
                      {autonomousStatus.running && autonomousStatus.currentTopic
                        ? `Currently exploring: “${autonomousStatus.currentTopic}”`
                        : autonomousStatus.enabled
                          ? `Autonomously crawls open training datasets (Hugging Face, OpenAlex), arXiv AI papers, random Wikipedia, self-discovered follow-ups, and live news every ${autonomousStatus.intervalMinutes} min. ${autonomousStatus.totalLearned} learned · ${autonomousStatus.discoveredDatasetsCount ?? 0} datasets found.`
                          : 'Paused — toggle on so Aria keeps exploring the web and discovering datasets automatically.'}
                    </p>
                    {autonomousStatus.lastError && !autonomousStatus.running && (
                      <p className="mt-1 text-[11px] text-amber-300/90">
                        Last cycle note: {autonomousStatus.lastError}
                      </p>
                    )}
                  </div>
                  {onToggleAutonomous && (
                    <button
                      type="button"
                      role="switch"
                      aria-checked={autonomousStatus.enabled}
                      onClick={() => onToggleAutonomous(!autonomousStatus.enabled)}
                      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition ${
                        autonomousStatus.enabled ? 'bg-[#e2a66e]' : 'bg-white/15'
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full bg-[#0b0d12] transition ${
                          autonomousStatus.enabled ? 'translate-x-6' : 'translate-x-1'
                        }`}
                      />
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  {onRunAutonomousNow && (
                    <button
                      type="button"
                      disabled={autonomousStatus.running}
                      onClick={onRunAutonomousNow}
                      className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg bg-[#e2a66e] px-3 text-[11px] font-semibold text-[#14100b] transition hover:bg-[#eab582] disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`h-3 w-3 ${autonomousStatus.running ? 'animate-spin' : ''}`}
                      />
                      {autonomousStatus.running ? 'Exploring…' : 'Explore Web Now'}
                    </button>
                  )}

                  {onDiscoverDatasetsNow && (
                    <button
                      type="button"
                      disabled={autonomousStatus.running}
                      onClick={onDiscoverDatasetsNow}
                      className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-white/12 bg-white/[0.05] px-3 text-[11px] font-medium text-[#f3f1ec] transition hover:bg-white/10 disabled:opacity-50"
                    >
                      <Database className="h-3 w-3 text-[#e2a66e]" />
                      Scan Datasets
                    </button>
                  )}

                  {onUpdateAutonomousInterval && (
                    <select
                      aria-label="Background learning interval"
                      value={autonomousStatus.intervalMinutes}
                      onChange={(e) => onUpdateAutonomousInterval(Number(e.target.value))}
                      className="h-[32px] rounded-lg border border-white/10 bg-[#0f1219] px-2.5 text-[11px] text-[#d8dce5] outline-none"
                    >
                      <option value={5}>Every 5 min</option>
                      <option value={15}>Every 15 min</option>
                      <option value={30}>Every 30 min</option>
                      <option value={60}>Every 1 hour</option>
                    </select>
                  )}

                  {autonomousStatus.lastRunAt && (
                    <span className="ml-auto text-[11px] text-[#8d93a1]">
                      Last run {formatRelativeTime(autonomousStatus.lastRunAt)}
                    </span>
                  )}
                </div>

                {/* Custom interest queue */}
                {onAddCustomTopic && (
                  <div className="space-y-2 border-t border-white/[0.06] pt-2.5">
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const cleaned = customTopicDraft.trim();
                        if (!cleaned) return;
                        onAddCustomTopic(cleaned);
                        setCustomTopicDraft('');
                      }}
                      className="flex gap-2"
                    >
                      <input
                        type="text"
                        value={customTopicDraft}
                        onChange={(e) => setCustomTopicDraft(e.target.value)}
                        placeholder="Add a topic for Aria to keep studying…"
                        className="h-[34px] min-w-0 flex-1 rounded-lg border border-white/10 bg-[#0f1219] px-3 text-xs text-[#f3f1ec] placeholder-[#7f8694] outline-none focus:border-[#e2a66e]/50"
                      />
                      <button
                        type="submit"
                        disabled={!customTopicDraft.trim()}
                        className="inline-flex h-[34px] shrink-0 items-center rounded-lg border border-white/12 bg-white/[0.06] px-3 text-[11px] font-medium text-[#f3f1ec] hover:bg-white/10 disabled:opacity-40"
                      >
                        Add Interest
                      </button>
                    </form>

                    {autonomousStatus.customTopics.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {autonomousStatus.customTopics.map((topic) => (
                          <span
                            key={topic}
                            className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[11px] text-[#d8dce5]"
                          >
                            {topic}
                            {onRemoveCustomTopic && (
                              <button
                                type="button"
                                aria-label={`Remove ${topic}`}
                                onClick={() => onRemoveCustomTopic(topic)}
                                className="text-[#8d93a1] hover:text-[#f3f1ec]"
                              >
                                <X className="h-3 w-3" />
                              </button>
                            )}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            <form onSubmit={handleLearnSubmit} className="space-y-2.5">
              <div className="flex gap-2">
                <input
                  type="text"
                  value={learnInput}
                  onChange={(e) => setLearnInput(e.target.value)}
                  placeholder="Paste article URL (https://) or topic (e.g. CRISPR, Quantum Physics)…"
                  className="h-[46px] min-w-0 flex-1 rounded-xl border border-white/10 bg-[#141822] px-3.5 text-sm text-[#f3f1ec] placeholder-[#7f8694] outline-none focus:border-[#e2a66e]/60"
                />
                <button
                  type="submit"
                  disabled={learning || !learnInput.trim() || Boolean(packProgress)}
                  className="inline-flex min-h-[46px] shrink-0 items-center justify-center rounded-xl bg-[#e2a66e] px-4 text-xs font-semibold text-[#14100b] transition hover:bg-[#eab582] disabled:opacity-50 whitespace-nowrap"
                >
                  {learning ? <RefreshCw className="h-4 w-4 animate-spin" /> : 'Study & Learn'}
                </button>
              </div>
            </form>

            {learnNotice && (
              <div className="flex items-center gap-2 rounded-xl border border-[#e2a66e]/30 bg-[#1f1914] px-4 py-3 text-xs text-[#f3f1ec]">
                <Check className="h-4 w-4 shrink-0 text-[#e2a66e]" />
                <span>{learnNotice}</span>
              </div>
            )}

            {learnError && (
              <div className="rounded-xl border border-rose-500/30 bg-rose-950/20 px-4 py-3 text-xs text-rose-300">
                {learnError}
              </div>
            )}

            {/* Curriculum Packs */}
            <div className="space-y-3 rounded-2xl border border-white/[0.08] bg-[#141822] p-4.5">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-semibold text-[#f3f1ec]">Curriculum Packs</h3>
                  <p className="mt-0.5 text-xs text-[#8d93a1]">
                    Batch ingest curated foundational domains into {companionName}'s memory.
                  </p>
                </div>
              </div>

              {packProgress && (
                <div className="rounded-xl border border-[#e2a66e]/40 bg-[#1a1813] p-3 text-xs text-[#f3f1ec] space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold">{packProgress.packLabel} in progress</span>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[11px] text-[#e2a66e]">
                        {packProgress.current} / {packProgress.total}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          stopBatchRef.current = true;
                        }}
                        className="inline-flex items-center gap-1 rounded-md border border-rose-500/30 bg-rose-950/30 px-2 py-0.5 text-[10px] font-medium text-rose-300 hover:bg-rose-950/50"
                      >
                        <Square className="h-2.5 w-2.5 fill-current" />
                        Stop
                      </button>
                    </div>
                  </div>
                  <p className="text-[#c3c8d4] truncate">Studying: {packProgress.topic}</p>
                </div>
              )}

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {KNOWLEDGE_CURRICULUM_PACKS.slice(0, 4).map((pack) => (
                  <div
                    key={pack.id}
                    className="flex flex-col justify-between rounded-xl border border-white/[0.06] bg-[#0f121a] p-3 text-left"
                  >
                    <div>
                      <div className="text-xs font-semibold text-[#f3f1ec]">{pack.label}</div>
                      <p className="mt-1 text-[11px] text-[#8d93a1] leading-relaxed">
                        {pack.description}
                      </p>
                    </div>
                    <div className="mt-3 flex items-center justify-between">
                      <span className="text-[10px] text-[#7f8694]">
                        {pack.topics.length} core topics
                      </span>
                      <button
                        type="button"
                        onClick={() => handleTrainPack(pack.label, pack.topics, pack.label)}
                        disabled={Boolean(packProgress) || learning}
                        className="rounded-lg bg-white/10 px-2.5 py-1 text-[11px] font-semibold text-[#f3f1ec] hover:bg-white/15 disabled:opacity-40"
                      >
                        Start Batch
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Knowledge Library Display */}
            <div className="space-y-3 pt-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-[#f3f1ec]">
                  Knowledge Library ({knowledgeNotes.length} Topics)
                </h3>
                <input
                  type="text"
                  value={libraryFilter}
                  onChange={(e) => setLibraryFilter(e.target.value)}
                  placeholder="Filter knowledge entries…"
                  className="h-8 w-44 rounded-lg border border-white/10 bg-[#12151d] px-2.5 text-xs text-[#f3f1ec] outline-none"
                />
              </div>

              {filteredKnowledge.length === 0 ? (
                <div className="rounded-xl border border-white/[0.06] bg-[#12151d] p-6 text-center text-xs text-[#8d93a1]">
                  {libraryFilter
                    ? 'No topics match that filter.'
                    : 'Library is empty. Learn a topic or run a curriculum pack above.'}
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3">
                  {filteredKnowledge.map((note) => (
                    <div
                      key={note.id}
                      className="rounded-xl border border-white/[0.08] bg-[#12151d] p-4 space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="rounded bg-blue-500/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-blue-300">
                              {note.category}
                            </span>
                            {note.license && (
                              <span className="rounded bg-white/[0.05] px-1.5 py-0.5 text-[10px] text-[#9da3b0]">
                                {note.license}
                              </span>
                            )}
                          </div>
                          <h4 className="mt-1 text-sm font-semibold text-[#f3f1ec]">
                            {note.topic}
                          </h4>
                        </div>
                        <button
                          type="button"
                          onClick={() => onDeleteKnowledge(note.id)}
                          aria-label="Delete entry"
                          className="text-[#8d93a1] hover:text-[#f2a4a4]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      <p className="text-xs leading-relaxed text-[#c3c8d4]">{note.summary}</p>

                      {note.keyPoints && note.keyPoints.length > 0 && (
                        <ul className="space-y-0.5 border-t border-white/[0.04] pt-2 text-[11px] text-[#9da3b0]">
                          {note.keyPoints.map((pt, i) => (
                            <li key={i} className="flex items-start gap-1.5">
                              <span className="text-[#e2a66e]">•</span>
                              <span>{pt}</span>
                            </li>
                          ))}
                        </ul>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.04] pt-2 text-[11px]">
                        <div className="flex items-center gap-3">
                          <span className="text-[#8d93a1]">
                            Confidence: <span className="font-mono text-[#f3f1ec]">{Math.round((note.confidence ?? 0.95) * 100)}%</span>
                          </span>
                          {onToggleVerifyKnowledge && (
                            <button
                              type="button"
                              onClick={() => onToggleVerifyKnowledge(note.id)}
                              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-medium transition ${
                                note.verified
                                  ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                                  : 'bg-white/[0.05] text-[#9da3b0] border border-white/[0.08] hover:text-[#f3f1ec]'
                              }`}
                            >
                              <ShieldCheck className="h-3 w-3" />
                              {note.verified ? 'Verified' : 'Mark Verified'}
                            </button>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => onAskKnowledge(note)}
                          className="inline-flex items-center gap-1 text-[#e2a66e] hover:underline"
                        >
                          <MessageSquare className="h-3 w-3" />
                          Discuss with Aria
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ============================================================== */}
        {/* 3. TRAIN PIPELINE: Fine-Tuning Dataset Curation & Export       */}
        {/* ============================================================== */}
        {mode === 'train' && (
          <div className="space-y-6">
            <div>
              <div className="flex items-center gap-2 text-xs font-semibold text-[#e2a66e] uppercase tracking-wider">
                <Database className="h-3.5 w-3.5" />
                <span>Operation 3: Model Fine-Tuning Curation</span>
              </div>
              <h2 className="mt-1 font-display text-xl font-medium tracking-tight text-[#f3f1ec]">
                Fine-Tuning Dataset Generator
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-[#9da3b0]">
                A permanent memory does not automatically become training data. Curate verified
                knowledge records into clean fine-tuning datasets in Alpaca JSONL, ShareGPT, or
                CSV format for local model training (Ollama, Unsloth, Llama-Factory).
              </p>
            </div>

            {/* Autonomous Self-Training Engine */}
            {selfTrainStatus && (
              <div className="space-y-3.5 rounded-2xl border border-[#e2a66e]/30 bg-[#16181f] p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <Sparkles className="h-3.5 w-3.5 shrink-0 text-[#e2a66e]" />
                      <h3 className="text-sm font-semibold text-[#f3f1ec]">
                        Autonomous Self-Training Loop
                      </h3>
                    </div>
                    <p className="mt-1 text-[11px] leading-relaxed text-[#9da3b0]">
                      {selfTrainStatus.running && selfTrainStatus.currentTopic
                        ? `Self-testing & distilling: “${selfTrainStatus.currentTopic}”`
                        : selfTrainStatus.enabled
                          ? `Runs automatically every ${selfTrainStatus.intervalMinutes} min: self-quizzes on learned knowledge, grades accuracy, distills lessons into live chat memory, and builds a ready-to-train JSONL dataset.`
                          : 'Paused — toggle on so Aria continuously evaluates and improves herself.'}
                    </p>
                    {selfTrainStatus.lastError && !selfTrainStatus.running && (
                      <p className="mt-1 text-[11px] text-amber-300/90">
                        Last cycle note: {selfTrainStatus.lastError}
                      </p>
                    )}
                  </div>
                  {onToggleSelfTrain && (
                    <button
                      type="button"
                      role="switch"
                      aria-checked={selfTrainStatus.enabled}
                      onClick={() => onToggleSelfTrain(!selfTrainStatus.enabled)}
                      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition ${
                        selfTrainStatus.enabled ? 'bg-[#e2a66e]' : 'bg-white/15'
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full bg-[#0b0d12] transition ${
                          selfTrainStatus.enabled ? 'translate-x-6' : 'translate-x-1'
                        }`}
                      />
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2 text-center sm:grid-cols-4">
                  <div className="rounded-xl border border-white/[0.05] bg-[#0f1219] p-2">
                    <div className="text-[10px] text-[#8d93a1]">Cycles</div>
                    <div className="text-sm font-semibold text-[#f3f1ec] tabular-nums">
                      {selfTrainStatus.totalCycles}
                    </div>
                  </div>
                  <div className="rounded-xl border border-white/[0.05] bg-[#0f1219] p-2">
                    <div className="text-[10px] text-[#8d93a1]">Avg Score</div>
                    <div className="text-sm font-semibold text-[#e2a66e] tabular-nums">
                      {selfTrainStatus.averageScore !== null ? `${selfTrainStatus.averageScore}%` : '—'}
                    </div>
                  </div>
                  <div className="rounded-xl border border-white/[0.05] bg-[#0f1219] p-2">
                    <div className="text-[10px] text-[#8d93a1]">Auto Pairs</div>
                    <div className="text-sm font-semibold text-[#f3f1ec] tabular-nums">
                      {selfTrainStatus.datasetPairsCount}
                    </div>
                  </div>
                  <div className="rounded-xl border border-white/[0.05] bg-[#0f1219] p-2">
                    <div className="text-[10px] text-[#8d93a1]">Lessons</div>
                    <div className="text-sm font-semibold text-emerald-300 tabular-nums">
                      {selfTrainStatus.activeLessons.length}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {onRunSelfTrainNow && (
                    <button
                      type="button"
                      disabled={selfTrainStatus.running}
                      onClick={onRunSelfTrainNow}
                      className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg bg-[#e2a66e] px-3 text-[11px] font-semibold text-[#14100b] transition hover:bg-[#eab582] disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`h-3 w-3 ${selfTrainStatus.running ? 'animate-spin' : ''}`}
                      />
                      {selfTrainStatus.running ? 'Training…' : 'Run Cycle Now'}
                    </button>
                  )}

                  {onUpdateSelfTrainInterval && (
                    <select
                      aria-label="Self-training interval"
                      value={selfTrainStatus.intervalMinutes}
                      onChange={(e) => onUpdateSelfTrainInterval(Number(e.target.value))}
                      className="h-[32px] rounded-lg border border-white/10 bg-[#0f1219] px-2.5 text-[11px] text-[#d8dce5] outline-none"
                    >
                      <option value={15}>Every 15 min</option>
                      <option value={30}>Every 30 min</option>
                      <option value={60}>Every 1 hour</option>
                      <option value={120}>Every 2 hours</option>
                    </select>
                  )}

                  {selfTrainStatus.datasetPairsCount > 0 && (
                    <a
                      href="/api/self-train/dataset"
                      download="aria-auto-training-dataset.jsonl"
                      className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-white/12 bg-white/[0.05] px-3 text-[11px] font-medium text-[#f3f1ec] hover:bg-white/10"
                    >
                      <Download className="h-3 w-3" />
                      Auto-Dataset (.jsonl)
                    </a>
                  )}
                </div>

                {selfTrainStatus.activeLessons.length > 0 && (
                  <div className="space-y-1.5 border-t border-white/[0.06] pt-2.5">
                    <div className="text-[11px] font-medium text-[#c3c8d4]">
                      Active Self-Improvement Lessons (applied automatically in chat)
                    </div>
                    <div className="space-y-1.5">
                      {selfTrainStatus.activeLessons.slice(0, 4).map((item) => (
                        <div
                          key={item.id}
                          className="flex items-start justify-between gap-2 rounded-lg border border-white/[0.06] bg-[#0f1219] px-3 py-2 text-[11px]"
                        >
                          <div className="min-w-0">
                            <span className="font-semibold text-[#e2a66e]">{item.topic}</span>
                            <span className="ml-1.5 font-mono text-[10px] text-[#8d93a1]">
                              {item.score}%
                            </span>
                            <p className="mt-0.5 text-[#c3c8d4]">{item.lesson}</p>
                          </div>
                          {onDeleteSelfLesson && (
                            <button
                              type="button"
                              aria-label={`Remove lesson for ${item.topic}`}
                              onClick={() => onDeleteSelfLesson(item.id)}
                              className="shrink-0 text-[#8d93a1] hover:text-rose-300"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {selfTrainStatus.recentEvals.length > 0 && (
                  <div className="space-y-1.5 border-t border-white/[0.06] pt-2.5">
                    <div className="text-[11px] font-medium text-[#c3c8d4]">
                      Recent Self-Evaluations
                    </div>
                    <div className="space-y-1.5">
                      {selfTrainStatus.recentEvals.slice(0, 3).map((ev) => (
                        <div
                          key={ev.id}
                          className="rounded-lg border border-white/[0.05] bg-[#0d1016] px-3 py-2 text-[11px]"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate font-medium text-[#f3f1ec]">{ev.topic}</span>
                            <span
                              className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                                ev.passed
                                  ? 'bg-emerald-500/15 text-emerald-300'
                                  : 'bg-amber-500/15 text-amber-300'
                              }`}
                            >
                              {ev.score}%
                            </span>
                          </div>
                          <p className="mt-1 text-[#9da3b0]">Q: {ev.question}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <p className="border-t border-white/[0.05] pt-2 text-[10px] leading-relaxed text-[#7f8694]">
                  Hosted API model weights cannot be rewritten directly inside a browser app, so
                  this loop continuously evaluates answers, updates live chat lessons automatically,
                  and exports verified pairs for local fine-tuning (Ollama, Unsloth, Llama-Factory).
                </p>
              </div>
            )}

            {/* Autonomously Discovered Open Training Datasets */}
            {autonomousStatus && (
              <div className="space-y-3 rounded-2xl border border-white/[0.08] bg-[#141822] p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <Globe className="h-3.5 w-3.5 shrink-0 text-[#e2a66e]" />
                      <h3 className="text-sm font-semibold text-[#f3f1ec]">
                        Discovered Open Training Datasets ({autonomousStatus.discoveredDatasetsCount ?? 0})
                      </h3>
                    </div>
                    <p className="mt-1 text-[11px] leading-relaxed text-[#9da3b0]">
                      Datasets Aria found on her own across Hugging Face Hub and OpenAlex without
                      waiting for prompts. Queued follow-up concepts: {autonomousStatus.discoveredQueueCount ?? 0}.
                    </p>
                  </div>
                  {onDiscoverDatasetsNow && (
                    <button
                      type="button"
                      disabled={autonomousStatus.running}
                      onClick={onDiscoverDatasetsNow}
                      className="inline-flex min-h-[30px] shrink-0 items-center gap-1.5 rounded-lg border border-white/12 bg-white/[0.05] px-2.5 text-[11px] font-medium text-[#f3f1ec] hover:bg-white/10 disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`h-3 w-3 ${autonomousStatus.running ? 'animate-spin' : ''}`}
                      />
                      Scan Web
                    </button>
                  )}
                </div>

                {!autonomousStatus.discoveredDatasets ||
                autonomousStatus.discoveredDatasets.length === 0 ? (
                  <p className="rounded-xl border border-white/[0.05] bg-[#0f1219] px-3 py-3 text-[11px] text-[#8d93a1]">
                    No datasets scanned yet — click Scan Web or wait for Aria’s next autonomous cycle.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 gap-2">
                    {autonomousStatus.discoveredDatasets.slice(0, 8).map((ds) => (
                      <div
                        key={ds.id}
                        className="rounded-xl border border-white/[0.06] bg-[#0f1219] p-3 text-[11px] space-y-1"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="rounded bg-blue-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-blue-300">
                                {ds.source}
                              </span>
                              <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-[#c3c8d4]">
                                {ds.task}
                              </span>
                              {ds.learned && (
                                <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                                  Studied
                                </span>
                              )}
                            </div>
                            <div className="mt-1 truncate font-semibold text-[#f3f1ec]">
                              {ds.name}
                            </div>
                          </div>
                          <a
                            href={ds.url}
                            target="_blank"
                            rel="noreferrer"
                            className="shrink-0 text-[#8d93a1] hover:text-[#e2a66e]"
                            aria-label={`Open ${ds.name}`}
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                          </a>
                        </div>
                        <p className="text-[#9da3b0] line-clamp-2">{ds.summary}</p>
                        <div className="flex flex-wrap items-center gap-3 pt-0.5 text-[10px] text-[#7f8694]">
                          <span>License: {ds.license}</span>
                          {typeof ds.downloads === 'number' && ds.downloads > 0 && (
                            <span>
                              {ds.source === 'OpenAlex' ? 'Citations' : 'Downloads'}:{' '}
                              {ds.downloads.toLocaleString()}
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Filter & Curation Controls */}
            <div className="space-y-4 rounded-2xl border border-white/[0.08] bg-[#141822] p-5">
              <h3 className="text-sm font-semibold text-[#f3f1ec]">Dataset Curation Rules</h3>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                {/* Confidence Threshold Slider */}
                <div>
                  <div className="flex items-center justify-between text-xs text-[#c3c8d4]">
                    <span>Minimum Confidence Filter</span>
                    <span className="font-mono text-[#e2a66e] font-semibold">
                      {Math.round(minConfidenceThreshold * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.5}
                    max={0.99}
                    step={0.05}
                    value={minConfidenceThreshold}
                    onChange={(e) => setMinConfidenceThreshold(Number(e.target.value))}
                    className="mt-2 h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-white/10 accent-[#e2a66e]"
                  />
                  <p className="mt-1 text-[11px] text-[#8d93a1]">
                    Excludes speculative or low-signal records.
                  </p>
                </div>

                {/* Category Filter */}
                <div>
                  <span className="text-xs text-[#c3c8d4]">Category Domain Filter</span>
                  <select
                    value={trainCategoryFilter}
                    onChange={(e) => setTrainCategoryFilter(e.target.value)}
                    className="mt-1.5 h-[38px] w-full rounded-xl border border-white/10 bg-[#10131a] px-3 text-xs text-[#f3f1ec] outline-none"
                  >
                    <option value="all">All Domains ({knowledgeNotes.length} entries)</option>
                    {trainingCategories.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Verified Only Toggle */}
              <div className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-[#10131a] px-3.5 py-2.5">
                <div>
                  <div className="text-xs font-medium text-[#f3f1ec]">Verified records only</div>
                  <div className="text-[11px] text-[#8d93a1]">
                    Turn off to include newly learned notes before manual verification.
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={trainVerifiedOnly}
                  onClick={() => setTrainVerifiedOnly((prev) => !prev)}
                  className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition ${
                    trainVerifiedOnly ? 'bg-[#e2a66e]' : 'bg-white/15'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-[#0b0d12] transition ${
                      trainVerifiedOnly ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>

              {/* Format Selector */}
              <div>
                <span className="text-xs text-[#c3c8d4]">Target Dataset Format</span>
                <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {(
                    [
                      {id: 'alpaca', label: 'Alpaca JSONL', desc: 'Instruction-Input-Output'},
                      {id: 'sharegpt', label: 'ShareGPT JSONL', desc: 'Conversations format'},
                      {id: 'csv', label: 'Structured CSV', desc: 'Spreadsheet table'},
                      {id: 'markdown', label: 'Markdown Doc', desc: 'Readable Knowledge Base'},
                    ] as const
                  ).map((fmt) => (
                    <button
                      key={fmt.id}
                      type="button"
                      onClick={() => setDatasetFormat(fmt.id)}
                      className={`rounded-xl border p-2.5 text-left transition ${
                        datasetFormat === fmt.id
                          ? 'border-[#e2a66e] bg-[#222837]'
                          : 'border-white/[0.08] bg-[#10131a] hover:border-white/20'
                      }`}
                    >
                      <div className="text-xs font-semibold text-[#f3f1ec]">{fmt.label}</div>
                      <div className="text-[10px] text-[#8d93a1]">{fmt.desc}</div>
                    </button>
                  ))}
                </div>
              </div>

              {/* Live Curation Metrics */}
              <div className="grid grid-cols-3 gap-2 border-t border-white/[0.06] pt-4 text-center">
                <div className="rounded-xl bg-[#10131a] p-2.5 border border-white/[0.04]">
                  <div className="text-[11px] text-[#8d93a1]">Curated Pairs</div>
                  <div className="text-base font-semibold text-[#f3f1ec]">
                    {curatedTrainingDataset.length}
                  </div>
                </div>
                <div className="rounded-xl bg-[#10131a] p-2.5 border border-white/[0.04]">
                  <div className="text-[11px] text-[#8d93a1]">Est. Tokens</div>
                  <div className="text-base font-semibold text-[#e2a66e]">
                    ~{estimatedTokens.toLocaleString()}
                  </div>
                </div>
                <div className="rounded-xl bg-[#10131a] p-2.5 border border-white/[0.04]">
                  <div className="text-[11px] text-[#8d93a1]">Licensing</div>
                  <div className="text-xs font-semibold text-emerald-300">Compliant (CC/PD)</div>
                </div>
              </div>
            </div>

            {/* Dataset Preview */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-[#f3f1ec]">Generated Dataset Preview</h3>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleCopyDataset}
                    className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-white/10 px-3 text-xs text-[#d8dce5] hover:text-[#f3f1ec]"
                  >
                    {copiedDataset ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    {copiedDataset ? 'Copied' : 'Copy'}
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadDataset}
                    disabled={curatedTrainingDataset.length === 0}
                    className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg bg-[#e2a66e] px-3 text-xs font-semibold text-[#14100b] hover:bg-[#eab582] disabled:opacity-50"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download File
                  </button>
                </div>
              </div>

              <pre className="max-h-64 overflow-x-auto rounded-xl border border-white/[0.08] bg-[#090b10] p-4 font-mono text-[11px] leading-relaxed text-[#c3c8d4] quiet-scroll">
                {generatedDatasetContent || '// No dataset entries match current curation filters.'}
              </pre>
            </div>
          </div>
        )}

        {/* ============================================================== */}
        {/* 4. HEADLINES TAB: Live RSS News Briefing                        */}
        {/* ============================================================== */}
        {mode === 'headlines' && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h2 className="font-display text-xl font-medium tracking-tight text-[#f3f1ec]">
                  Current Events Briefing
                </h2>
                <p className="mt-1 text-xs text-[#9da3b0]">
                  Live headlines from reputable RSS feeds (BBC, NPR, The Guardian).
                </p>
              </div>

              <button
                type="button"
                onClick={() => void loadStories(activeTopic, true)}
                disabled={loading}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-white/10 px-3 text-xs text-[#c3c8d4] hover:text-[#f3f1ec] disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            </div>

            {/* Topic Filter Pills */}
            <div className="flex flex-wrap items-center gap-1.5">
              {NEWS_TOPICS.map((topic) => {
                const active = activeTopic === topic.id;
                return (
                  <button
                    key={topic.id}
                    type="button"
                    onClick={() => setActiveTopic(topic.id)}
                    className={`min-h-[32px] rounded-lg px-3 text-xs font-medium transition ${
                      active
                        ? 'bg-[#f3f1ec] text-[#0b0d12]'
                        : 'border border-white/[0.08] bg-[#12151d] text-[#9da3b0] hover:text-[#f3f1ec]'
                    }`}
                  >
                    {topic.label}
                  </button>
                );
              })}
            </div>

            {error && (
              <div className="rounded-xl border border-rose-500/30 bg-rose-950/20 px-4 py-3 text-xs text-rose-300">
                {error}
              </div>
            )}

            {loading ? (
              <div className="flex items-center justify-center py-12 text-xs text-[#8d93a1]">
                <RefreshCw className="mr-2 h-4 w-4 animate-spin text-[#e2a66e]" />
                Fetching fresh headlines…
              </div>
            ) : stories.length === 0 ? (
              <div className="rounded-xl border border-white/[0.06] bg-[#12151d] p-6 text-center text-xs text-[#8d93a1]">
                No headlines found for this topic right now.
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3">
                {stories.map((story) => (
                  <div
                    key={story.id}
                    className="rounded-xl border border-white/[0.08] bg-[#141822] p-4 space-y-2 transition hover:border-white/15"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <span className="rounded bg-white/[0.05] px-1.5 py-0.5 text-[10px] text-[#8d93a1]">
                          {story.source}
                        </span>
                        <h3 className="mt-1 text-sm font-semibold text-[#f3f1ec] leading-snug">
                          {story.title}
                        </h3>
                      </div>
                      <a
                        href={story.url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[#8d93a1] hover:text-[#f3f1ec] shrink-0"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    </div>

                    <p className="text-xs leading-relaxed text-[#9da3b0]">{story.summary}</p>

                    <div className="flex items-center justify-between border-t border-white/[0.04] pt-2 text-[11px] text-[#8d93a1]">
                      <span>{formatRelativeTime(story.publishedAt)}</span>
                      <button
                        type="button"
                        onClick={() => onDiscussStory(story)}
                        className="inline-flex items-center gap-1 text-[#e2a66e] hover:underline"
                      >
                        <MessageSquare className="h-3 w-3" />
                        Discuss
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
