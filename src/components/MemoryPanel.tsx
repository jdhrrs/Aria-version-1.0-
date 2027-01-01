import {FormEvent, useMemo, useState} from 'react';
import {
  Plus,
  Trash2,
  Download,
  Check,
  Search,
  Sparkles,
  ShieldCheck,
  Clock,
  ExternalLink,
  Edit2,
  Save,
  X,
  Filter,
  Brain,
  BookOpen,
  User,
  Users,
  AlertTriangle,
} from 'lucide-react';
import type {StorageProfile, WipeReport} from '../lib/storageVault';
import {
  AMBIENT_OPTIONS,
  COMPANION_PRESETS,
  CompanionSettings,
  MemoryType,
  ResponseLength,
  StructuredMemory,
  VOICE_OPTIONS,
} from '../types';
import {soundEngine} from '../lib/soundEffects';

interface MemoryPanelProps {
  settings: CompanionSettings;
  memories: StructuredMemory[];
  profiles: StorageProfile[];
  activeProfileId: string;
  wipeReport?: WipeReport | null;
  onCreateProfile: (label: string) => void;
  onSwitchProfile: (profileId: string) => void;
  onOpenWebLearner: () => void;
  onUpdateSettings: (patch: Partial<CompanionSettings>) => void;
  onSelectPreset: (presetId: string) => void;
  onAddMemory: (memory: Omit<StructuredMemory, 'id' | 'createdAt'>) => void;
  onUpdateMemory: (id: string, patch: Partial<StructuredMemory>) => void;
  onDeleteMemory: (id: string) => void;
  onDeduplicateMemories: () => {removedCount: number; duplicateGroups: number};
  onExportBackup: () => void;
  onClearAllData: () => void;
}

export function MemoryPanel({
  settings,
  memories,
  profiles,
  activeProfileId,
  wipeReport,
  onCreateProfile,
  onSwitchProfile,
  onOpenWebLearner,
  onUpdateSettings,
  onSelectPreset,
  onAddMemory,
  onUpdateMemory,
  onDeleteMemory,
  onDeduplicateMemories,
  onExportBackup,
  onClearAllData,
}: MemoryPanelProps) {
  // New memory form state
  const [newTopic, setNewTopic] = useState('');
  const [newContent, setNewContent] = useState('');
  const [newType, setNewType] = useState<MemoryType>('personal');
  const [newCategory, setNewCategory] = useState('');
  const [newConfidence, setNewConfidence] = useState(0.95);
  const [newVerified, setNewVerified] = useState(true);
  const [isAddingOpen, setIsAddingOpen] = useState(false);

  // Search & Filter state
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | MemoryType>('all');
  const [verifiedFilter, setVerifiedFilter] = useState<'all' | 'verified' | 'unverified'>('all');

  // Edit inline state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editContent, setEditContent] = useState('');
  const [editTopic, setEditTopic] = useState('');

  // Deduplication & Profile notice
  const [dedupNotice, setDedupNotice] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [newProfileLabel, setNewProfileLabel] = useState('');
  const [showNewProfileInput, setShowNewProfileInput] = useState(false);

  const activeProfile = useMemo(
    () => profiles.find((p) => p.id === activeProfileId) ?? profiles[0],
    [profiles, activeProfileId]
  );

  // Filtered memory list
  const filteredMemories = useMemo(() => {
    return memories.filter((m) => {
      if (typeFilter !== 'all' && m.type !== typeFilter) return false;
      if (verifiedFilter === 'verified' && !m.verified) return false;
      if (verifiedFilter === 'unverified' && m.verified) return false;
      if (!searchQuery.trim()) return true;

      const q = searchQuery.toLowerCase();
      return (
        m.topic.toLowerCase().includes(q) ||
        m.content.toLowerCase().includes(q) ||
        (m.category && m.category.toLowerCase().includes(q)) ||
        (m.tags && m.tags.some((t) => t.toLowerCase().includes(q))) ||
        (m.sourceName && m.sourceName.toLowerCase().includes(q)) ||
        (m.license && m.license.toLowerCase().includes(q))
      );
    });
  }, [memories, typeFilter, verifiedFilter, searchQuery]);

  // Counts
  const counts = useMemo(() => {
    const personal = memories.filter((m) => m.type === 'personal').length;
    const knowledge = memories.filter((m) => m.type === 'knowledge').length;
    const interaction = memories.filter((m) => m.type === 'interaction').length;
    const verified = memories.filter((m) => m.verified).length;
    return {all: memories.length, personal, knowledge, interaction, verified};
  }, [memories]);

  const handleAddSubmit = (e: FormEvent) => {
    e.preventDefault();
    const content = newContent.trim();
    if (!content) return;

    onAddMemory({
      type: newType,
      topic: newTopic.trim() || (newType === 'personal' ? 'Personal Preference' : 'Researched Fact'),
      content,
      category: newCategory.trim() || (newType === 'personal' ? 'Personal' : 'Knowledge'),
      confidence: newConfidence,
      verified: newVerified,
      tags: [newType, ...(newCategory ? [newCategory.toLowerCase()] : [])],
      dateCollected: new Date().toISOString().slice(0, 10),
      license: newType === 'personal' ? 'User-Shared (Private)' : 'Public Domain Reference',
    });

    setNewContent('');
    setNewTopic('');
    setNewCategory('');
    setIsAddingOpen(false);
  };

  const handleRunDeduplication = () => {
    const res = onDeduplicateMemories();
    if (res.removedCount > 0) {
      setDedupNotice(`Merged and removed ${res.removedCount} duplicate/near-duplicate entries.`);
    } else {
      setDedupNotice('No duplicates found. Your memory library is clean and unique.');
    }
    window.setTimeout(() => setDedupNotice(null), 4000);
  };

  const startEdit = (m: StructuredMemory) => {
    setEditingId(m.id);
    setEditTopic(m.topic);
    setEditContent(m.content);
  };

  const saveEdit = (id: string) => {
    if (!editContent.trim()) return;
    onUpdateMemory(id, {
      topic: editTopic.trim() || 'Memory',
      content: editContent.trim(),
    });
    setEditingId(null);
  };

  return (
    <div className="quiet-scroll h-full overflow-y-auto px-5 py-6 space-y-8 pb-24 lg:pb-8">
      {/* Structured Memory & Knowledge Center */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="font-display text-xl font-medium tracking-tight text-[#f3f1ec]">
              Memory & Knowledge Architecture
            </h2>
            <p className="mt-1 text-xs text-[#9da3b0]">
              Private on-device memory store. Researched knowledge and personal facts are stored
              with source citations, licenses, and confidence scoring.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onOpenWebLearner}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-white/10 bg-[#141822] px-3 text-xs font-medium text-[#d8dce5] transition hover:border-[#e2a66e]/50 hover:text-[#e2a66e] whitespace-nowrap"
            >
              <BookOpen className="h-3.5 w-3.5 text-[#e2a66e]" />
              Learn & Train
            </button>
            <button
              type="button"
              onClick={handleRunDeduplication}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-white/10 bg-[#141822] px-3 text-xs font-medium text-[#d8dce5] transition hover:border-[#e2a66e]/50 hover:text-[#e2a66e] whitespace-nowrap"
            >
              <Sparkles className="h-3.5 w-3.5 text-[#e2a66e]" />
              Deduplicate
            </button>
            <button
              type="button"
              onClick={() => setIsAddingOpen(!isAddingOpen)}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-[#e2a66e] px-3 text-xs font-semibold text-[#14100b] transition hover:bg-[#eab582] whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Memory
            </button>
          </div>
        </div>

        {/* Isolated Browser Profiles */}
        <div className="rounded-2xl border border-white/[0.08] bg-[#12151d] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Users className="h-4 w-4 text-[#e2a66e]" />
              <span className="text-xs font-semibold text-[#f3f1ec]">
                Profile &amp; Memory Isolation
              </span>
              <span className="rounded bg-[#e2a66e]/15 px-2 py-0.5 text-[10px] font-medium text-[#e2a66e]">
                Active: {activeProfile?.label || 'Primary'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setShowNewProfileInput((v) => !v)}
              className="inline-flex min-h-[30px] items-center gap-1 rounded-lg border border-white/10 bg-[#171b26] px-2.5 text-[11px] font-medium text-[#d8dce5] hover:border-[#e2a66e]/50 hover:text-[#e2a66e]"
            >
              <Plus className="h-3 w-3" />
              New Isolated Profile
            </button>
          </div>
          <p className="text-[11px] leading-relaxed text-[#8d93a1]">
            Each profile maintains its own separate storage namespace for chats, memories,
            knowledge notes, settings, and Studio creations—multiple users on the same browser
            never see or overwrite each other&apos;s records.
          </p>

          <div className="flex flex-wrap gap-1.5">
            {profiles.map((prof) => {
              const isCurrent = prof.id === activeProfileId;
              return (
                <button
                  key={prof.id}
                  type="button"
                  onClick={() => {
                    if (!isCurrent) onSwitchProfile(prof.id);
                  }}
                  className={`min-h-[32px] rounded-lg border px-3 text-xs font-medium transition ${
                    isCurrent
                      ? 'border-[#e2a66e] bg-[#e2a66e]/15 text-[#f3f1ec]'
                      : 'border-white/10 bg-[#171b26] text-[#9da3b0] hover:border-white/25 hover:text-[#f3f1ec]'
                  }`}
                >
                  {prof.label}
                </button>
              );
            })}
          </div>

          {showNewProfileInput && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const cleaned = newProfileLabel.trim();
                if (!cleaned) return;
                onCreateProfile(cleaned);
                setNewProfileLabel('');
                setShowNewProfileInput(false);
              }}
              className="flex gap-2 pt-1"
            >
              <input
                type="text"
                value={newProfileLabel}
                onChange={(e) => setNewProfileLabel(e.target.value)}
                maxLength={32}
                placeholder="Profile name (e.g. Work, Alex, Guest)…"
                className="h-[36px] min-w-0 flex-1 rounded-lg border border-white/10 bg-[#0f1219] px-3 text-xs text-[#f3f1ec] placeholder-[#7f8694] outline-none focus:border-[#e2a66e]/60"
              />
              <button
                type="submit"
                disabled={!newProfileLabel.trim()}
                className="inline-flex h-[36px] shrink-0 items-center rounded-lg bg-[#e2a66e] px-3 text-xs font-semibold text-[#14100b] hover:bg-[#eab582] disabled:opacity-45"
              >
                Create &amp; Switch
              </button>
            </form>
          )}
        </div>

        {dedupNotice && (
          <div className="flex items-center gap-2 rounded-xl border border-[#e2a66e]/30 bg-[#1f1914] px-4 py-2.5 text-xs text-[#f3f1ec]">
            <Check className="h-4 w-4 shrink-0 text-[#e2a66e]" />
            <span>{dedupNotice}</span>
          </div>
        )}

        {/* Add Memory Modal / Expander */}
        {isAddingOpen && (
          <form
            onSubmit={handleAddSubmit}
            className="space-y-3.5 rounded-2xl border border-[#e2a66e]/40 bg-[#161a24] p-4.5 text-xs text-[#f3f1ec]"
          >
            <div className="flex items-center justify-between border-b border-white/[0.08] pb-2.5">
              <span className="font-semibold text-sm text-[#f3f1ec]">New Structured Memory</span>
              <button
                type="button"
                onClick={() => setIsAddingOpen(false)}
                className="text-[#8d93a1] hover:text-[#f3f1ec]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  {id: 'personal', label: 'Personal Fact', Icon: User},
                  {id: 'knowledge', label: 'Knowledge', Icon: BookOpen},
                  {id: 'interaction', label: 'Interaction', Icon: Brain},
                ] as const
              ).map(({id, label, Icon}) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setNewType(id)}
                  className={`flex min-h-[38px] items-center justify-center gap-1.5 rounded-xl border text-xs font-medium transition ${
                    newType === id
                      ? 'border-[#e2a66e] bg-[#222837] text-[#e2a66e]'
                      : 'border-white/[0.08] bg-[#12151d] text-[#9da3b0] hover:border-white/20'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <label className="block">
                <span className="text-[11px] text-[#9da3b0]">Topic or Subject</span>
                <input
                  type="text"
                  value={newTopic}
                  onChange={(e) => setNewTopic(e.target.value)}
                  placeholder={newType === 'personal' ? 'e.g. Favorite drink, Goal' : 'e.g. Quantum Computing'}
                  className="mt-1 h-[38px] w-full rounded-xl border border-white/10 bg-[#10131a] px-3 text-xs text-[#f3f1ec] outline-none focus:border-[#e2a66e]/60"
                />
              </label>
              <label className="block">
                <span className="text-[11px] text-[#9da3b0]">Category Domain</span>
                <input
                  type="text"
                  value={newCategory}
                  onChange={(e) => setNewCategory(e.target.value)}
                  placeholder="e.g. Personal, Science, Technology"
                  className="mt-1 h-[38px] w-full rounded-xl border border-white/10 bg-[#10131a] px-3 text-xs text-[#f3f1ec] outline-none focus:border-[#e2a66e]/60"
                />
              </label>
            </div>

            <label className="block">
              <span className="text-[11px] text-[#9da3b0]">Content / Fact Statement</span>
              <textarea
                value={newContent}
                onChange={(e) => setNewContent(e.target.value)}
                rows={3}
                placeholder="Detail what Aria should remember accurately..."
                className="mt-1 w-full rounded-xl border border-white/10 bg-[#10131a] p-3 text-xs leading-relaxed text-[#f3f1ec] outline-none focus:border-[#e2a66e]/60 resize-none"
              />
            </label>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex items-center gap-4">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={newVerified}
                    onChange={(e) => setNewVerified(e.target.checked)}
                    className="h-4 w-4 accent-[#e2a66e]"
                  />
                  <span className="text-xs text-[#c3c8d4]">Mark as Verified</span>
                </label>
                <div className="flex items-center gap-1.5 text-xs text-[#9da3b0]">
                  <span>Confidence:</span>
                  <span className="font-mono text-[#f3f1ec]">{Math.round(newConfidence * 100)}%</span>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setIsAddingOpen(false)}
                  className="min-h-[36px] px-3 text-xs text-[#9da3b0] hover:text-[#f3f1ec]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="min-h-[36px] rounded-xl bg-[#e2a66e] px-4 text-xs font-semibold text-[#14100b] transition hover:bg-[#eab582]"
                >
                  Save to Memory
                </button>
              </div>
            </div>
          </form>
        )}

        {/* Search & Filter Controls */}
        <div className="space-y-2.5">
          <div className="relative">
            <Search className="absolute left-3.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#7f8694]" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search memories, facts, citations, or licenses…"
              className="h-[40px] w-full rounded-xl border border-white/10 bg-[#141822] pl-9 pr-3.5 text-xs text-[#f3f1ec] placeholder-[#7f8694] outline-none focus:border-[#e2a66e]/60"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                {id: 'all', label: `All (${counts.all})`},
                {id: 'personal', label: `Personal (${counts.personal})`},
                {id: 'knowledge', label: `Knowledge (${counts.knowledge})`},
                {id: 'interaction', label: `Interactions (${counts.interaction})`},
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setTypeFilter(tab.id)}
                className={`min-h-[30px] rounded-lg px-2.5 text-[11px] font-medium transition ${
                  typeFilter === tab.id
                    ? 'bg-[#f3f1ec] text-[#0b0d12]'
                    : 'bg-[#12151d] text-[#9da3b0] hover:text-[#f3f1ec] border border-white/[0.06]'
                }`}
              >
                {tab.label}
              </button>
            ))}

            <div className="ml-auto flex items-center gap-1">
              <button
                type="button"
                onClick={() =>
                  setVerifiedFilter(
                    verifiedFilter === 'all' ? 'verified' : verifiedFilter === 'verified' ? 'unverified' : 'all'
                  )
                }
                className={`min-h-[30px] rounded-lg px-2.5 text-[11px] font-medium transition border ${
                  verifiedFilter !== 'all'
                    ? 'border-[#e2a66e]/60 bg-[#1f1a14] text-[#e2a66e]'
                    : 'border-white/[0.06] bg-[#12151d] text-[#8d93a1]'
                }`}
              >
                <ShieldCheck className="inline h-3 w-3 mr-1" />
                {verifiedFilter === 'verified'
                  ? 'Verified only'
                  : verifiedFilter === 'unverified'
                  ? 'Unverified only'
                  : 'All status'}
              </button>
            </div>
          </div>
        </div>

        {/* Memory List */}
        {filteredMemories.length === 0 ? (
          <div className="rounded-xl border border-white/[0.06] bg-[#12151d] p-6 text-center text-xs text-[#8d93a1]">
            {searchQuery
              ? 'No memories match that filter.'
              : 'No memories saved yet. Talk with Aria or use "Add Memory" above.'}
          </div>
        ) : (
          <div className="space-y-3">
            {filteredMemories.map((mem) => {
              const isEditing = editingId === mem.id;
              const isPersonal = mem.type === 'personal';
              const confPercent = Math.round((mem.confidence ?? 0.95) * 100);

              return (
                <div
                  key={mem.id}
                  className="rounded-xl border border-white/[0.08] bg-[#12151d] p-3.5 transition hover:border-white/15"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${
                          isPersonal
                            ? 'bg-amber-400/10 text-[#e2a66e] border border-amber-400/20'
                            : mem.type === 'knowledge'
                            ? 'bg-blue-400/10 text-[#93c5fd] border border-blue-400/20'
                            : 'bg-emerald-400/10 text-[#a7f3d0] border border-emerald-400/20'
                        }`}
                      >
                        {isPersonal ? <User className="h-2.5 w-2.5" /> : <BookOpen className="h-2.5 w-2.5" />}
                        {mem.type}
                      </span>

                      {mem.category && (
                        <span className="rounded-md bg-white/[0.05] px-1.5 py-0.5 text-[10px] text-[#c3c8d4]">
                          {mem.category}
                        </span>
                      )}

                      <button
                        type="button"
                        onClick={() => onUpdateMemory(mem.id, {verified: !mem.verified})}
                        title="Click to toggle verified status"
                        className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-medium transition ${
                          mem.verified
                            ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                            : 'bg-white/5 text-[#8d93a1] border border-white/10 hover:text-white'
                        }`}
                      >
                        <ShieldCheck className="h-2.5 w-2.5" />
                        {mem.verified ? 'Verified' : 'Unverified'}
                      </button>

                      <span className="text-[10px] text-[#8d93a1]">
                        Confidence: <span className="text-[#f3f1ec] font-mono">{confPercent}%</span>
                      </span>
                    </div>

                    <div className="flex items-center gap-1">
                      {isEditing ? (
                        <button
                          type="button"
                          onClick={() => saveEdit(mem.id)}
                          aria-label="Save changes"
                          className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-emerald-400 hover:bg-white/5"
                        >
                          <Save className="h-3.5 w-3.5" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => startEdit(mem)}
                          aria-label="Edit memory"
                          className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[#8d93a1] transition hover:bg-white/5 hover:text-[#f3f1ec]"
                        >
                          <Edit2 className="h-3 w-3" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onDeleteMemory(mem.id)}
                        aria-label="Delete memory"
                        className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[#8d93a1] transition hover:bg-white/5 hover:text-[#f2a4a4]"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>

                  {isEditing ? (
                    <div className="mt-2.5 space-y-2">
                      <input
                        type="text"
                        value={editTopic}
                        onChange={(e) => setEditTopic(e.target.value)}
                        className="h-8 w-full rounded-lg border border-white/15 bg-[#171b26] px-2.5 text-xs text-[#f3f1ec] outline-none"
                      />
                      <textarea
                        value={editContent}
                        onChange={(e) => setEditContent(e.target.value)}
                        rows={2}
                        className="w-full rounded-lg border border-white/15 bg-[#171b26] p-2 text-xs leading-relaxed text-[#f3f1ec] outline-none resize-none"
                      />
                    </div>
                  ) : (
                    <div className="mt-2">
                      <div className="text-xs font-semibold text-[#f3f1ec]">{mem.topic}</div>
                      <p className="mt-1 text-xs leading-relaxed text-[#c3c8d4]">{mem.content}</p>
                    </div>
                  )}

                  {mem.keyPoints && mem.keyPoints.length > 0 && (
                    <ul className="mt-2 space-y-0.5 border-t border-white/[0.04] pt-2 text-[11px] text-[#9da3b0]">
                      {mem.keyPoints.map((pt, i) => (
                        <li key={i} className="flex items-start gap-1.5">
                          <span className="text-[#e2a66e]">•</span>
                          <span>{pt}</span>
                        </li>
                      ))}
                    </ul>
                  )}

                  {/* Citation & Licensing Footer */}
                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.04] pt-2 text-[10px] text-[#8d93a1]">
                    <div className="flex flex-wrap items-center gap-2">
                      {mem.sourceName && (
                        <span>
                          Source:{' '}
                          {mem.sourceUrl ? (
                            <a
                              href={mem.sourceUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-0.5 text-[#e2a66e] hover:underline"
                            >
                              {mem.sourceName}
                              <ExternalLink className="h-2.5 w-2.5" />
                            </a>
                          ) : (
                            <span className="text-[#c3c8d4]">{mem.sourceName}</span>
                          )}
                        </span>
                      )}
                      {mem.license && (
                        <span className="rounded bg-white/[0.04] px-1.5 py-0.5 text-[#9da3b0]">
                          {mem.license}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 font-mono text-[10px]">
                      <span>Saved: {mem.dateCollected}</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Export & Data Controls */}
        <div className="flex flex-wrap items-center gap-3 pt-3">
          <button
            type="button"
            onClick={onExportBackup}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-white/10 bg-[#141822] px-4 text-xs font-medium text-[#f3f1ec] transition hover:border-white/25 whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5" />
            Export Structured Backup (JSON)
          </button>

          {confirmClear ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  onClearAllData();
                  setConfirmClear(false);
                }}
                className="min-h-[40px] rounded-xl bg-amber-600 px-4 text-xs font-semibold text-white transition hover:bg-amber-500 whitespace-nowrap shrink-0"
              >
                Confirm wipe
              </button>
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                className="min-h-[40px] px-3 text-xs text-[#9da3b0] hover:text-[#f3f1ec] whitespace-nowrap shrink-0"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmClear(true)}
              className="min-h-[40px] px-3 text-xs font-medium text-[#9da3b0] transition hover:text-[#f2cfa4] whitespace-nowrap shrink-0"
            >
              Clear all memories
            </button>
          )}
        </div>

        {wipeReport && (
          <div className="flex items-start gap-2.5 rounded-xl border border-emerald-500/30 bg-emerald-950/20 px-4 py-3 text-xs text-emerald-200">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
            <div className="space-y-0.5">
              <div className="font-semibold text-emerald-100">
                Permanent deletion complete across all local and server stores
              </div>
              <p className="text-[11px] text-emerald-200/80">
                Removed {wipeReport.localStorageKeysRemoved} storage records, cleared session
                storage, purged {wipeReport.indexedDbDatabasesCleared} IndexedDB stores and{' '}
                {wipeReport.cachesCleared} offline caches
                {wipeReport.serverIndexesCleared
                  ? ', and wiped server background learning indexes.'
                  : '.'}{' '}
                Deleted entries will not reappear after refresh.
              </p>
            </div>
          </div>
        )}
      </section>

      {/* Persona appearance selector */}
      <section className="space-y-4 border-t border-white/[0.08] pt-7">
        <h2 className="font-display text-xl font-medium tracking-tight text-[#f3f1ec]">
          Appearance
        </h2>
        <p className="mt-1 text-xs text-[#9da3b0]">
          Choose a studio portrait or switch to your own 3D VRM character.
        </p>
        <div className="mt-4 grid grid-cols-3 gap-3">
          {COMPANION_PRESETS.map((preset) => {
            const active = settings.presetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => onSelectPreset(preset.id)}
                className={`group overflow-hidden rounded-xl border text-left transition ${
                  active
                    ? 'border-[#e2a66e] bg-[#181c26]'
                    : 'border-white/[0.08] bg-[#12151d] hover:border-white/25'
                }`}
              >
                <div className="aspect-[3/4] w-full overflow-hidden bg-[#0b0d12]">
                  <img
                    src={preset.portraitUrl}
                    alt={preset.name}
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover object-top transition duration-300 group-hover:scale-[1.03]"
                  />
                </div>
                <div className="px-2.5 py-2">
                  <div className="text-xs font-semibold text-[#f3f1ec] truncate">{preset.name}</div>
                  <div className="text-[11px] text-[#8d93a1] truncate">{preset.tagline}</div>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Personality & Identity */}
      <section className="space-y-4 border-t border-white/[0.08] pt-7">
        <h2 className="font-display text-xl font-medium tracking-tight text-[#f3f1ec]">
          Personality
        </h2>

        <label className="block">
          <span className="text-xs font-medium text-[#c3c8d4]">Name</span>
          <input
            type="text"
            value={settings.name}
            onChange={(e) => onUpdateSettings({name: e.target.value})}
            maxLength={32}
            className="mt-1.5 h-[44px] w-full rounded-xl border border-white/10 bg-[#141822] px-3.5 text-sm text-[#f3f1ec] outline-none focus:border-[#e2a66e]/60"
          />
        </label>

        <label className="block">
          <span className="text-xs font-medium text-[#c3c8d4]">How she speaks & thinks</span>
          <textarea
            value={settings.personaPrompt}
            onChange={(e) => onUpdateSettings({personaPrompt: e.target.value})}
            rows={4}
            className="mt-1.5 w-full rounded-xl border border-white/10 bg-[#141822] p-3.5 text-sm leading-relaxed text-[#f3f1ec] outline-none focus:border-[#e2a66e]/60 resize-none"
          />
        </label>

        <div>
          <span className="text-xs font-medium text-[#c3c8d4]">Reply length</span>
          <div className="mt-2 grid grid-cols-3 gap-1 rounded-xl bg-[#12151d] p-1 border border-white/[0.06]">
            {(['concise', 'balanced', 'detailed'] as ResponseLength[]).map((opt) => (
              <button
                key={opt}
                type="button"
                onClick={() => onUpdateSettings({responseLength: opt})}
                className={`min-h-[38px] rounded-lg text-xs font-medium capitalize transition whitespace-nowrap shrink-0 ${
                  settings.responseLength === opt
                    ? 'bg-[#f3f1ec] text-[#0b0d12]'
                    : 'text-[#9da3b0] hover:text-[#f3f1ec]'
                }`}
              >
                {opt}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Voice Controls */}
      <section className="space-y-4 border-t border-white/[0.08] pt-7">
        <h2 className="font-display text-xl font-medium tracking-tight text-[#f3f1ec]">Voice</h2>

        <div className="grid grid-cols-2 gap-1 rounded-xl bg-[#12151d] p-1 border border-white/[0.06]">
          <button
            type="button"
            onClick={() => onUpdateSettings({voiceEngine: 'studio'})}
            className={`min-h-[38px] rounded-lg text-xs font-medium transition whitespace-nowrap shrink-0 ${
              settings.voiceEngine === 'studio'
                ? 'bg-[#f3f1ec] text-[#0b0d12]'
                : 'text-[#9da3b0] hover:text-[#f3f1ec]'
            }`}
          >
            Natural Voice
          </button>
          <button
            type="button"
            onClick={() => onUpdateSettings({voiceEngine: 'device'})}
            className={`min-h-[38px] rounded-lg text-xs font-medium transition whitespace-nowrap shrink-0 ${
              settings.voiceEngine === 'device'
                ? 'bg-[#f3f1ec] text-[#0b0d12]'
                : 'text-[#9da3b0] hover:text-[#f3f1ec]'
            }`}
          >
            Device Voice
          </button>
        </div>

        {settings.voiceEngine === 'studio' && (
          <div className="grid grid-cols-2 gap-2">
            {VOICE_OPTIONS.map((v) => {
              const active = settings.voice === v.id;
              return (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => onUpdateSettings({voice: v.id})}
                  className={`min-h-[48px] rounded-xl border px-3.5 py-2 text-left transition ${
                    active
                      ? 'border-[#e2a66e] bg-[#1a1f2b] text-[#f3f1ec]'
                      : 'border-white/[0.08] bg-[#12151d] text-[#c3c8d4] hover:border-white/25'
                  }`}
                >
                  <div className="text-xs font-semibold">{v.label}</div>
                  <div className="text-[11px] text-[#8d93a1]">{v.tone}</div>
                </button>
              );
            })}
          </div>
        )}

        <div className="space-y-3 pt-1">
          <label className="flex min-h-[44px] cursor-pointer items-center justify-between gap-4">
            <div>
              <div className="text-sm font-medium text-[#f3f1ec]">Speak replies automatically</div>
              <div className="text-xs text-[#8d93a1]">Play audio whenever she responds</div>
            </div>
            <input
              type="checkbox"
              checked={settings.autoSpeak}
              onChange={(e) => onUpdateSettings({autoSpeak: e.target.checked})}
              className="h-5 w-5 accent-[#e2a66e]"
            />
          </label>

          <label className="flex min-h-[44px] cursor-pointer items-center justify-between gap-4">
            <div>
              <div className="text-sm font-medium text-[#f3f1ec]">Hands-free listening</div>
              <div className="text-xs text-[#8d93a1]">Keep mic open between spoken turns</div>
            </div>
            <input
              type="checkbox"
              checked={settings.handsFree}
              onChange={(e) => onUpdateSettings({handsFree: e.target.checked})}
              className="h-5 w-5 accent-[#e2a66e]"
            />
          </label>
        </div>
      </section>

      {/* Ambient Audio Atmosphere */}
      <section className="space-y-4 border-t border-white/[0.08] pt-7">
        <h2 className="font-display text-xl font-medium tracking-tight text-[#f3f1ec]">
          Room atmosphere
        </h2>
        <p className="text-xs leading-relaxed text-[#9da3b0]">
          Soft acoustic presence that plays gently in the background.
        </p>

        <div className="grid grid-cols-2 gap-2">
          {AMBIENT_OPTIONS.map((opt) => {
            const active = settings.ambientSound === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  onUpdateSettings({ambientSound: opt.id});
                  soundEngine.setAmbient(opt.id, settings.ambientVolume);
                }}
                className={`min-h-[48px] rounded-xl border px-3.5 py-2 text-left transition ${
                  active
                    ? 'border-[#e2a66e] bg-[#1a1f2b] text-[#f3f1ec]'
                    : 'border-white/[0.08] bg-[#12151d] text-[#c3c8d4] hover:border-white/25'
                }`}
              >
                <div className="text-xs font-semibold">{opt.label}</div>
                <div className="text-[11px] text-[#8d93a1]">{opt.note}</div>
              </button>
            );
          })}
        </div>

        {settings.ambientSound !== 'off' && (
          <label className="mt-4 block">
            <div className="flex items-center justify-between text-xs text-[#c3c8d4]">
              <span>Ambient level</span>
              <span className="font-mono tabular-nums text-[#9da3b0]">
                {Math.round(settings.ambientVolume * 100)}%
              </span>
            </div>
            <input
              type="range"
              min={0.05}
              max={1}
              step={0.05}
              value={settings.ambientVolume}
              onChange={(e) => {
                const nextVol = Number(e.target.value);
                onUpdateSettings({ambientVolume: nextVol});
                soundEngine.setAmbientVolume(nextVol);
              }}
              className="mt-2 h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-white/10 accent-[#e2a66e]"
            />
          </label>
        )}
      </section>
    </div>
  );
}
