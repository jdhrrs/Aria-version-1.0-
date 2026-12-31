import {ClipboardEvent, DragEvent, FormEvent, KeyboardEvent, useEffect, useRef, useState} from 'react';
import {
  Mic,
  MicOff,
  Send,
  Volume2,
  RotateCcw,
  ExternalLink,
  Globe,
  GraduationCap,
  Terminal,
  Copy,
  Check,
  ImagePlus,
  X,
} from 'lucide-react';
import {
  ChatImageAttachment,
  ChatMessage,
  ChatMode,
  Mood,
  MOOD_STYLES,
  STUDY_STARTERS,
  STUDY_SUBJECTS,
  StudyStyle,
  StudySubject,
  TECH_STARTERS,
  TECH_TOPICS,
  TechStyle,
  TechTopic,
} from '../types';

interface ChatPanelProps {
  companionName: string;
  chatMode: ChatMode;
  studySubject: StudySubject;
  studyStyle: StudyStyle;
  techTopic: TechTopic;
  techStyle: TechStyle;
  messages: ChatMessage[];
  isThinking: boolean;
  isListening: boolean;
  interimTranscript: string;
  errorMessage: string | null;
  voiceNotice: string | null;
  onChangeMode: (mode: ChatMode) => void;
  onChangeSubject: (subject: StudySubject) => void;
  onChangeStudyStyle: (style: StudyStyle) => void;
  onChangeTechTopic: (topic: TechTopic) => void;
  onChangeTechStyle: (style: TechStyle) => void;
  onSend: (text: string, images?: ChatImageAttachment[]) => void;
  onToggleMic: () => void;
  onReplay: (text: string, mood?: Mood) => void;
  onClearChat: () => void;
}

const MAX_IMAGES_PER_MESSAGE = 3;
const MAX_IMAGE_DIMENSION = 1400;
const MAX_BASE64_LENGTH = 4_400_000;
const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const IMAGE_EXT_REGEX = /\.(jpe?g|png|webp|gif|bmp|heic|heif|avif|tiff?)$/i;

function isLikelyImageFile(file: File, fromImagePicker = false): boolean {
  if (fromImagePicker) return true;
  if (file.type && file.type.toLowerCase().startsWith('image/')) return true;
  if (file.name && IMAGE_EXT_REGEX.test(file.name)) return true;
  return false;
}

function normalizeMimeType(rawMime: string, dataUrl: string, fileName: string): string {
  const lower = rawMime.toLowerCase();
  if (lower === 'image/jpg') return 'image/jpeg';
  if (ALLOWED_IMAGE_TYPES.has(lower)) return lower;
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,/i);
  if (match) {
    const sniffed = match[1].toLowerCase();
    if (sniffed === 'image/jpg') return 'image/jpeg';
    if (ALLOWED_IMAGE_TYPES.has(sniffed)) return sniffed;
  }
  if (/\.png$/i.test(fileName)) return 'image/png';
  if (/\.webp$/i.test(fileName)) return 'image/webp';
  if (/\.gif$/i.test(fileName)) return 'image/gif';
  return 'image/jpeg';
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Could not read that image file.'));
      }
    };
    reader.onerror = () => reject(new Error('Could not read that image file.'));
    reader.readAsDataURL(file);
  });
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('That image format could not be decoded.'));
    img.src = src;
  });
}

function extractBase64(dataUrl: string): string {
  const commaIdx = dataUrl.indexOf(',');
  return commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
}

async function compressImageFile(file: File): Promise<ChatImageAttachment> {
  const rawUrl = await readFileAsDataUrl(file);
  const rawBase64 = extractBase64(rawUrl);
  const detectedMime = normalizeMimeType(file.type || '', rawUrl, file.name || '');

  // Preserve small PNGs, JPEGs, WebPs, and GIFs as-is so crisp line art or text stays untouched
  if (
    ALLOWED_IMAGE_TYPES.has(detectedMime) &&
    (detectedMime === 'image/gif' ||
      ((detectedMime === 'image/png' || detectedMime === 'image/jpeg' || detectedMime === 'image/webp') &&
        file.size > 0 &&
        file.size < 450_000)) &&
    rawBase64.length > 0 &&
    rawBase64.length <= MAX_BASE64_LENGTH
  ) {
    return {
      mimeType: detectedMime,
      data: rawBase64,
      dataUrl: rawUrl.startsWith('data:image/')
        ? rawUrl
        : `data:${detectedMime};base64,${rawBase64}`,
      name: file.name || 'image',
    };
  }

  let img: HTMLImageElement;
  try {
    img = await loadHtmlImage(rawUrl);
  } catch {
    throw new Error(
      /\.heic|\.heif/i.test(file.name || '')
        ? 'That HEIC photo could not be decoded in this browser. Try sharing a JPG or screenshot instead.'
        : 'That image format could not be read. Try a JPG, PNG, or WebP screenshot.'
    );
  }
  const drawScaled = (maxDim: number, quality: number): string => {
    const longest = Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height, 1);
    const scale = Math.min(1, maxDim / longest);
    const width = Math.max(1, Math.round((img.naturalWidth || img.width) * scale));
    const height = Math.max(1, Math.round((img.naturalHeight || img.height) * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Image processing is not available in this browser.');
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    return canvas.toDataURL('image/jpeg', quality);
  };

  let dataUrl = drawScaled(MAX_IMAGE_DIMENSION, 0.82);
  let data = extractBase64(dataUrl);

  if (data.length > MAX_BASE64_LENGTH) {
    dataUrl = drawScaled(1024, 0.72);
    data = extractBase64(dataUrl);
  }
  if (data.length > MAX_BASE64_LENGTH) {
    throw new Error('That image is too large. Try cropping or picking a smaller photo.');
  }

  return {
    mimeType: 'image/jpeg',
    data,
    dataUrl,
    name: file.name || 'photo.jpg',
  };
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'});
}

function CodeBlock({language, code}: {language: string; code: string}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="my-2 overflow-hidden rounded-xl border border-white/10 bg-[#0a0d13]">
      <div className="flex items-center justify-between border-b border-white/[0.08] px-3 py-1.5 text-[11px] text-[#8d93a1]">
        <span className="font-mono">{language || 'code'}</span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex min-h-[26px] items-center gap-1 text-[11px] font-medium text-[#c8cdd9] transition hover:text-[#e2a66e]"
        >
          {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="quiet-scroll overflow-x-auto p-3 font-mono text-[12.5px] leading-relaxed text-[#ece9e1]">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function MessageBody({text}: {text: string}) {
  const parts: Array<{kind: 'text'; value: string} | {kind: 'code'; lang: string; value: string}> = [];
  const regex = /```([a-zA-Z0-9_+-]*)\n?([\s\S]*?)```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push({kind: 'text', value: text.slice(lastIndex, match.index)});
    }
    parts.push({kind: 'code', lang: match[1] ?? '', value: match[2].replace(/\n$/, '')});
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    parts.push({kind: 'text', value: text.slice(lastIndex)});
  }

  if (parts.length === 1 && parts[0].kind === 'text') {
    return <span className="whitespace-pre-wrap">{text}</span>;
  }

  return (
    <div className="space-y-1.5">
      {parts.map((part, idx) =>
        part.kind === 'code' ? (
          <CodeBlock key={idx} language={part.lang} code={part.value} />
        ) : (
          <span key={idx} className="block whitespace-pre-wrap">
            {part.value.trim()}
          </span>
        )
      )}
    </div>
  );
}

export function ChatPanel({
  companionName,
  chatMode,
  studySubject,
  studyStyle,
  techTopic,
  techStyle,
  messages,
  isThinking,
  isListening,
  interimTranscript,
  errorMessage,
  voiceNotice,
  onChangeMode,
  onChangeSubject,
  onChangeStudyStyle,
  onChangeTechTopic,
  onChangeTechStyle,
  onSend,
  onToggleMic,
  onReplay,
  onClearChat,
}: ChatPanelProps) {
  const [draft, setDraft] = useState('');
  const [pendingImages, setPendingImages] = useState<ChatImageAttachment[]>([]);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [isProcessingImages, setIsProcessingImages] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<{url: string; name?: string} | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const dragDepthRef = useRef(0);

  const isStudy = chatMode === 'study';
  const isTech = chatMode === 'tech';
  const useMultiLine = isStudy || isTech;
  const subjectLabel = STUDY_SUBJECTS.find((s) => s.id === studySubject)?.label ?? 'General';
  const techLabel = TECH_TOPICS.find((t) => t.id === techTopic)?.label ?? 'Code Debug';

  useEffect(() => {
    endRef.current?.scrollIntoView({behavior: 'smooth'});
  }, [messages.length, isThinking, interimTranscript]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, isTech ? 168 : 136)}px`;
  }, [draft, useMultiLine, isTech]);

  useEffect(() => {
    if (!lightboxImage) return;
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxImage(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxImage]);

  const addImageFiles = async (incoming: File[], fromImagePicker = false) => {
    const imageFiles = incoming.filter((f) => isLikelyImageFile(f, fromImagePicker));
    if (imageFiles.length === 0) {
      setUploadError('Please choose an image file (JPG, PNG, WebP, or GIF).');
      return;
    }

    const remaining = MAX_IMAGES_PER_MESSAGE - pendingImages.length;
    if (remaining <= 0) {
      setUploadError(`You can attach up to ${MAX_IMAGES_PER_MESSAGE} photos per message.`);
      return;
    }

    const toProcess = imageFiles.slice(0, remaining);
    if (imageFiles.length > remaining) {
      setUploadError(
        `Only the first ${remaining} photo${remaining === 1 ? '' : 's'} were added (max ${MAX_IMAGES_PER_MESSAGE}).`
      );
    } else {
      setUploadError(null);
    }

    setIsProcessingImages(true);
    try {
      const processed = await Promise.all(toProcess.map((file) => compressImageFile(file)));
      setPendingImages((prev) => [...prev, ...processed].slice(0, MAX_IMAGES_PER_MESSAGE));
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Unable to attach that photo.');
    } finally {
      setIsProcessingImages(false);
    }
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length > 0) {
      void addImageFiles(files, true);
    }
  };

  const removePendingImage = (index: number) => {
    setPendingImages((prev) => prev.filter((_, i) => i !== index));
    setUploadError(null);
  };

  const handlePaste = (e: ClipboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items ?? []);
    const files: File[] = [];
    for (const item of items) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
    if (files.length > 0) {
      void addImageFiles(files, false);
    }
  };

  const handleDragEnter = (e: DragEvent<HTMLDivElement>) => {
    if (!Array.from(e.dataTransfer.types).includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDragging(true);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!Array.from(e.dataTransfer.types).includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!Array.from(e.dataTransfer.types).includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setIsDragging(false);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!Array.from(e.dataTransfer.types).includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDragging(false);
    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length > 0) {
      void addImageFiles(files);
    }
  };

  const submitDraft = () => {
    const trimmed = draft.trim();
    if ((!trimmed && pendingImages.length === 0) || isThinking || isProcessingImages) return;
    const attachments = pendingImages.length > 0 ? pendingImages : undefined;
    setDraft('');
    setPendingImages([]);
    setUploadError(null);
    onSend(trimmed, attachments);
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    submitDraft();
  };

  const handleTextareaKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submitDraft();
    }
  };

  const starters = isTech
    ? TECH_STARTERS[techTopic]
    : isStudy
      ? STUDY_STARTERS[studySubject]
      : [
          'Catch me up on the news today.',
          'Look up the weather in Austin today.',
          'How are you doing tonight?',
          'Help me think through my week.',
        ];

  return (
    <div
      className="relative flex h-full min-h-0 flex-col"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {isDragging && (
        <div className="pointer-events-none absolute inset-3 z-30 flex items-center justify-center rounded-2xl border-2 border-dashed border-[#e2a66e] bg-[#0b0d12]/85 backdrop-blur-sm">
          <div className="flex flex-col items-center gap-2 text-center">
            <ImagePlus className="h-8 w-8 text-[#e2a66e]" />
            <p className="text-sm font-medium text-[#f3f1ec]">Drop image to share with {companionName}</p>
            <p className="text-xs text-[#9da3b0]">Up to {MAX_IMAGES_PER_MESSAGE} photos or screenshots</p>
          </div>
        </div>
      )}
      {/* Mode switcher & subtle utility bar */}
      <div className="shrink-0 border-b border-white/[0.08] px-5 py-3 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="inline-grid grid-cols-3 gap-1 rounded-xl border border-white/[0.06] bg-[#12151d] p-1">
            <button
              type="button"
              onClick={() => onChangeMode('companion')}
              className={`min-h-[32px] rounded-lg px-2.5 text-xs font-medium transition whitespace-nowrap ${
                chatMode === 'companion'
                  ? 'bg-[#f3f1ec] text-[#0b0d12]'
                  : 'text-[#9da3b0] hover:text-[#f3f1ec]'
              }`}
            >
              Chat
            </button>
            <button
              type="button"
              onClick={() => onChangeMode('study')}
              className={`inline-flex min-h-[32px] items-center justify-center gap-1 rounded-lg px-2.5 text-xs font-medium transition whitespace-nowrap ${
                isStudy
                  ? 'bg-[#e2a66e] text-[#14100b] font-semibold'
                  : 'text-[#9da3b0] hover:text-[#f3f1ec]'
              }`}
            >
              <GraduationCap className="h-3.5 w-3.5" />
              Study
            </button>
            <button
              type="button"
              onClick={() => onChangeMode('tech')}
              className={`inline-flex min-h-[32px] items-center justify-center gap-1 rounded-lg px-2.5 text-xs font-medium transition whitespace-nowrap ${
                isTech
                  ? 'bg-[#e2a66e] text-[#14100b] font-semibold'
                  : 'text-[#9da3b0] hover:text-[#f3f1ec]'
              }`}
            >
              <Terminal className="h-3.5 w-3.5" />
              Tech
            </button>
          </div>

          {messages.length > 0 && (
            <button
              type="button"
              onClick={onClearChat}
              className="inline-flex min-h-[32px] items-center gap-1.5 text-xs font-medium text-[#9da3b0] transition hover:text-[#f3f1ec] whitespace-nowrap shrink-0"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              New thread
            </button>
          )}
        </div>

        {isStudy ? (
          <div className="space-y-2">
            <div className="flex items-center gap-1 overflow-x-auto pb-0.5 quiet-scroll">
              {STUDY_SUBJECTS.map((subj) => {
                const active = studySubject === subj.id;
                return (
                  <button
                    key={subj.id}
                    type="button"
                    onClick={() => onChangeSubject(subj.id)}
                    className={`min-h-[30px] rounded-lg px-2.5 text-xs font-medium transition whitespace-nowrap shrink-0 ${
                      active
                        ? 'bg-[#1e2432] text-[#e2a66e] border border-[#e2a66e]/40'
                        : 'text-[#9da3b0] hover:bg-white/[0.04] hover:text-[#f3f1ec] border border-transparent'
                    }`}
                  >
                    {subj.label}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center justify-between gap-3 text-[11px] text-[#8d93a1]">
              <span>12th-grade tutor · Separate thread</span>
              <button
                type="button"
                onClick={() => onChangeStudyStyle(studyStyle === 'guide' ? 'direct' : 'guide')}
                className="underline decoration-white/20 underline-offset-4 transition hover:text-[#e2a66e] whitespace-nowrap shrink-0"
              >
                {studyStyle === 'guide' ? 'Guide step by step' : 'Explain directly'}
              </button>
            </div>
          </div>
        ) : isTech ? (
          <div className="space-y-2">
            <div className="flex items-center gap-1 overflow-x-auto pb-0.5 quiet-scroll">
              {TECH_TOPICS.map((item) => {
                const active = techTopic === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onChangeTechTopic(item.id)}
                    className={`min-h-[30px] rounded-lg px-2.5 text-xs font-medium transition whitespace-nowrap shrink-0 ${
                      active
                        ? 'bg-[#1e2432] text-[#e2a66e] border border-[#e2a66e]/40'
                        : 'text-[#9da3b0] hover:bg-white/[0.04] hover:text-[#f3f1ec] border border-transparent'
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center justify-between gap-3 text-[11px] text-[#8d93a1]">
              <span>Code & IT support · Separate thread</span>
              <button
                type="button"
                onClick={() => onChangeTechStyle(techStyle === 'triage' ? 'quickfix' : 'triage')}
                className="underline decoration-white/20 underline-offset-4 transition hover:text-[#e2a66e] whitespace-nowrap shrink-0"
              >
                {techStyle === 'triage' ? 'Step-by-step triage' : 'Quick fix'}
              </button>
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-2 text-xs text-[#9da3b0]">
            <span className="tabular-nums">{messages.length} messages</span>
            <span aria-hidden="true">·</span>
            <span>Stored locally</span>
          </div>
        )}
      </div>

      {/* Scrollable conversation stream */}
      <div className="quiet-scroll flex-1 space-y-6 overflow-y-auto px-5 py-5">
        {messages.length === 0 ? (
          <div className="flex h-full flex-col justify-center py-8">
            <p className="font-display text-2xl font-medium tracking-tight text-[#f3f1ec] text-balance">
              {isTech
                ? `${techLabel} assistant`
                : isStudy
                  ? `${subjectLabel} homework help`
                  : `Say hello to ${companionName}`}
            </p>
            <p className="mt-2 max-w-sm text-sm leading-relaxed text-[#9da3b0]">
              {isTech
                ? 'Paste code, upload a screenshot of an error, or describe a helpdesk ticket. This thread stays separate so personal chats and memories stay clean.'
                : isStudy
                  ? 'Upload a photo of a homework problem, type a question, or speak out loud. This thread stays separate so personal chats and memories are never affected.'
                  : `Speak hands-free, type a message, or upload a photo for ${companionName} to read and help solve. Anything you share stays saved privately in your browser.`}
            </p>
            <div className="mt-5 flex flex-wrap items-center gap-2">
              <label className="relative inline-flex min-h-[40px] cursor-pointer items-center gap-2 overflow-hidden rounded-xl border border-[#e2a66e]/45 bg-[#1a1815] px-4 py-2 text-xs font-semibold text-[#e2a66e] transition hover:border-[#e2a66e] hover:bg-[#241f18]">
                <ImagePlus className="h-4 w-4 shrink-0" />
                <span>Upload photo</span>
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  disabled={pendingImages.length >= MAX_IMAGES_PER_MESSAGE || isProcessingImages}
                  onChange={handleFileInputChange}
                  aria-label="Upload or take a photo"
                  className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                />
              </label>
              {starters.map((starter) => (
                <button
                  key={starter}
                  type="button"
                  onClick={() => onSend(starter)}
                  className="min-h-[40px] rounded-xl border border-white/10 bg-[#12151d] px-4 py-2 text-left text-xs font-medium text-[#d8dce5] transition hover:border-[#e2a66e]/45 hover:text-[#f3f1ec]"
                >
                  {starter}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => {
            const isUser = msg.role === 'user';
            const moodLabel = msg.mood ? MOOD_STYLES[msg.mood]?.label : undefined;
            return (
              <div
                key={msg.id}
                className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
              >
                <div className="mb-1.5 flex items-center gap-2 text-[11px] text-[#8d93a1]">
                  <span>{isUser ? 'You' : companionName}</span>
                  {!isUser && moodLabel && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{moodLabel}</span>
                    </>
                  )}
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">{formatTime(msg.timestamp)}</span>
                </div>

                <div
                  className={`max-w-[92%] rounded-2xl px-4 py-3 text-[15px] leading-relaxed ${
                    isUser
                      ? 'bg-[#e2a66e] text-[#14100b] font-medium'
                      : 'bg-[#141822] text-[#ece9e1] border border-white/[0.06]'
                  }`}
                >
                  {msg.images && msg.images.length > 0 && (
                    <div
                      className={`mb-2 grid gap-2 ${
                        msg.images.length === 1 ? 'grid-cols-1' : 'grid-cols-2'
                      }`}
                    >
                      {msg.images.map((img, idx) => (
                        <button
                          key={`${msg.id}-img-${idx}`}
                          type="button"
                          onClick={() => setLightboxImage({url: img.dataUrl, name: img.name})}
                          className="group relative overflow-hidden rounded-xl border border-black/15 bg-black/10 text-left focus:outline-none focus:ring-2 focus:ring-white/60"
                          aria-label={`View uploaded image ${img.name || idx + 1}`}
                        >
                          <img
                            src={img.dataUrl}
                            alt={img.name || 'Uploaded image'}
                            className={`w-full object-cover transition duration-200 group-hover:scale-[1.02] ${
                              msg.images!.length === 1 ? 'max-h-[260px]' : 'h-[110px]'
                            }`}
                          />
                        </button>
                      ))}
                    </div>
                  )}
                  <MessageBody text={msg.text} />
                </div>

                {!isUser && msg.searchQuery && (
                  <div className="mt-2 inline-flex max-w-[88%] items-center gap-1.5 text-[11px] text-[#9da3b0]">
                    <Globe className="h-3 w-3 shrink-0 text-[#e2a66e]" />
                    <span className="truncate">Looked up “{msg.searchQuery}”</span>
                  </div>
                )}

                {!isUser && msg.sources && msg.sources.length > 0 && (
                  <div className={`${msg.searchQuery ? 'mt-1' : 'mt-2'} flex max-w-[88%] flex-col gap-1`}>
                    {msg.sources.map((src) => (
                      <a
                        key={src.url}
                        href={src.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 text-[11px] text-[#9da3b0] transition hover:text-[#e2a66e]"
                      >
                        <ExternalLink className="h-3 w-3 shrink-0" />
                        <span className="truncate">
                          {src.source} · {src.title}
                        </span>
                      </a>
                    ))}
                  </div>
                )}

                {!isUser && (
                  <button
                    type="button"
                    onClick={() => onReplay(msg.text, msg.mood)}
                    className="mt-1.5 inline-flex min-h-[30px] items-center gap-1.5 text-[11px] font-medium text-[#8d93a1] transition hover:text-[#e2a66e] whitespace-nowrap shrink-0"
                  >
                    <Volume2 className="h-3 w-3" />
                    Play voice
                  </button>
                )}
              </div>
            );
          })
        )}

        {interimTranscript && (
          <div className="flex flex-col items-end">
            <span className="mb-1.5 text-[11px] text-[#8d93a1]">Listening…</span>
            <div className="max-w-[88%] rounded-2xl border border-dashed border-[#e2a66e]/40 bg-[#141822] px-4 py-2.5 text-sm italic text-[#d9d6ce]">
              {interimTranscript}
            </div>
          </div>
        )}

        {isThinking && (
          <div className="flex flex-col items-start">
            <span className="mb-1.5 text-[11px] text-[#8d93a1]">{companionName}</span>
            <div className="rounded-2xl border border-white/[0.06] bg-[#141822] px-4 py-3 text-sm text-[#9da3b0]">
              Thinking…
            </div>
          </div>
        )}

        {errorMessage && (
          <div className="rounded-xl border border-amber-500/30 bg-[#1c1614] px-4 py-3 text-xs leading-relaxed text-[#f2cfa4]">
            {errorMessage}
          </div>
        )}

        {voiceNotice && !errorMessage && (
          <p className="text-xs text-[#9da3b0]">{voiceNotice}</p>
        )}

        <div ref={endRef} />
      </div>

      {/* Message composer dock */}
      <form
        onSubmit={handleSubmit}
        className="border-t border-white/[0.08] bg-[#0e1118] px-4 py-3 pb-safe"
      >
        {pendingImages.length > 0 && (
          <div className="mb-2.5 flex items-center gap-2 overflow-x-auto pb-0.5 quiet-scroll">
            {pendingImages.map((img, idx) => (
              <div
                key={`${img.name || 'img'}-${idx}`}
                className="relative h-14 w-14 shrink-0 overflow-hidden rounded-xl border border-white/15 bg-[#161a24]"
              >
                <img
                  src={img.dataUrl}
                  alt={img.name || `Attachment ${idx + 1}`}
                  className="h-full w-full object-cover"
                />
                <button
                  type="button"
                  onClick={() => removePendingImage(idx)}
                  aria-label="Remove attached photo"
                  className="absolute right-0.5 top-0.5 inline-flex h-5 w-5 items-center justify-center rounded-full bg-black/75 text-[#f3f1ec] transition hover:bg-black"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ))}
            {pendingImages.length < MAX_IMAGES_PER_MESSAGE && (
              <label
                className="relative inline-flex h-14 w-14 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-xl border border-dashed border-white/15 bg-[#161a24] text-[#9da3b0] transition hover:border-[#e2a66e]/60 hover:text-[#e2a66e]"
                aria-label="Add another photo"
              >
                <ImagePlus className="h-4 w-4" />
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  disabled={isProcessingImages}
                  onChange={handleFileInputChange}
                  className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                />
              </label>
            )}
          </div>
        )}

        {uploadError && (
          <p className="mb-2 text-[11px] text-[#f2cfa4]">{uploadError}</p>
        )}

        {isProcessingImages && (
          <p className="mb-2 text-[11px] text-[#9da3b0]">Preparing photo…</p>
        )}

        <div className="flex items-end gap-2">
          <label
            aria-label="Upload or take a photo"
            title="Upload or take a photo (or paste / drag)"
            className={`relative inline-flex h-[46px] w-[46px] shrink-0 items-center justify-center overflow-hidden rounded-xl border border-white/10 bg-[#161a24] text-[#d8dce5] transition ${
              pendingImages.length >= MAX_IMAGES_PER_MESSAGE || isProcessingImages
                ? 'cursor-not-allowed opacity-40'
                : 'cursor-pointer hover:border-[#e2a66e]/50 hover:text-[#e2a66e] active:scale-[0.97]'
            }`}
          >
            <ImagePlus className="h-4 w-4" />
            <input
              type="file"
              accept="image/*"
              multiple
              disabled={pendingImages.length >= MAX_IMAGES_PER_MESSAGE || isProcessingImages}
              onChange={handleFileInputChange}
              aria-label="Upload or take a photo"
              className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
            />
          </label>

          <button
            type="button"
            onClick={onToggleMic}
            aria-label={isListening ? 'Stop voice input' : 'Start voice input'}
            className={`inline-flex h-[46px] w-[46px] shrink-0 items-center justify-center rounded-xl border transition active:scale-[0.97] ${
              isListening
                ? 'border-[#f3f1ec] bg-[#f3f1ec] text-[#0b0d12]'
                : 'border-white/10 bg-[#161a24] text-[#d8dce5] hover:border-[#e2a66e]/50 hover:text-[#e2a66e]'
            }`}
          >
            {isListening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
          </button>

          {useMultiLine ? (
            <textarea
              ref={textareaRef}
              rows={1}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={handleTextareaKeyDown}
              onPaste={handlePaste}
              placeholder={
                pendingImages.length > 0
                  ? 'Add a question about this image (optional)…'
                  : isTech
                    ? 'Paste code, error log, or upload a screenshot…'
                    : `Ask a ${subjectLabel.toLowerCase()} question or upload a photo…`
              }
              className={`min-h-[46px] min-w-0 flex-1 resize-none rounded-xl border border-white/10 bg-[#161a24] px-4 py-3 text-[#f3f1ec] placeholder-[#7f8694] outline-none transition focus:border-[#e2a66e]/60 ${
                isTech
                  ? 'max-h-[168px] font-mono text-[13px] leading-relaxed'
                  : 'max-h-[136px] text-[15px] leading-snug'
              }`}
            />
          ) : (
            <input
              type="text"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onPaste={handlePaste}
              placeholder={
                pendingImages.length > 0
                  ? 'Add a question about this image (optional)…'
                  : `Write to ${companionName} or add a photo…`
              }
              className="h-[46px] min-w-0 flex-1 rounded-xl border border-white/10 bg-[#161a24] px-4 text-[15px] text-[#f3f1ec] placeholder-[#7f8694] outline-none transition focus:border-[#e2a66e]/60"
            />
          )}

          <button
            type="submit"
            disabled={(!draft.trim() && pendingImages.length === 0) || isThinking || isProcessingImages}
            aria-label="Send message"
            className="inline-flex h-[46px] w-[46px] shrink-0 items-center justify-center rounded-xl bg-[#e2a66e] text-[#14100b] transition hover:bg-[#eab582] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Send className="h-4 w-4" />
          </button>
        </div>
      </form>

      {lightboxImage && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Full size image preview"
          onClick={() => setLightboxImage(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm"
        >
          <button
            type="button"
            onClick={() => setLightboxImage(null)}
            aria-label="Close image preview"
            className="absolute right-4 top-4 inline-flex h-10 w-10 items-center justify-center rounded-full border border-white/15 bg-[#141822]/90 text-[#f3f1ec] transition hover:bg-[#1e2432]"
          >
            <X className="h-5 w-5" />
          </button>
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[88vh] max-w-[92vw] flex-col items-center gap-2"
          >
            <img
              src={lightboxImage.url}
              alt={lightboxImage.name || 'Uploaded image'}
              className="max-h-[82vh] max-w-full rounded-xl border border-white/10 object-contain"
            />
            {lightboxImage.name && (
              <p className="text-xs text-[#9da3b0]">{lightboxImage.name}</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
