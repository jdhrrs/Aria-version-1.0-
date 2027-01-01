import {useMemo, useRef, useState} from 'react';
import {
  Check,
  Copy,
  Download,
  Smartphone,
  Upload,
  Cpu,
  RefreshCw,
  Server,
  Zap,
  ShieldCheck,
  AlertCircle,
  ExternalLink,
} from 'lucide-react';
import {QRCodeSVG} from 'qrcode.react';
import {
  generateAndroidSetupScript,
  HostOS,
  PhoneRamTier,
  RAM_TIER_MODELS,
} from '../lib/androidBuilder';
import {usePWAInstall} from '../hooks/usePWAInstall';
import {apiFetch} from '../lib/apiClient';
import {
  AvatarMode,
  DEFAULT_MODEL_PROVIDERS,
  ModelProviderConfig,
  ModelProviderType,
  ProviderStatus,
} from '../types';

interface SetupPanelProps {
  companionName: string;
  avatarMode: AvatarMode;
  vrmFileName: string | null;
  modelProvider: ModelProviderConfig;
  onUpdateModelProvider: (provider: ModelProviderConfig) => void;
  onSelectVrmFile: (file: File) => void;
  onSetAvatarMode: (mode: AvatarMode) => void;
}

export function SetupPanel({
  companionName,
  avatarMode,
  vrmFileName,
  modelProvider,
  onUpdateModelProvider,
  onSelectVrmFile,
  onSetAvatarMode,
}: SetupPanelProps) {
  const {isInstallable, isInstalled, isIOS, isAndroid, install} = usePWAInstall();
  const [hostOS, setHostOS] = useState<HostOS>('windows');
  const [ramTier, setRamTier] = useState<PhoneRamTier>('8gb');
  const [copied, setCopied] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  // Model provider testing state
  const [testing, setTesting] = useState(false);
  const [providerStatus, setProviderStatus] = useState<ProviderStatus | null>(null);

  const mobileUrl = useMemo(() => {
    if (typeof window === 'undefined') {
      return 'https://ais-pre-j2r2dtqq4tq4l2hn2i2mpf-619333516483.us-west1.run.app';
    }
    return window.location.origin.replace('//ais-dev-', '//ais-pre-');
  }, []);

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(mobileUrl);
      setLinkCopied(true);
      window.setTimeout(() => setLinkCopied(false), 2000);
    } catch {
      setLinkCopied(false);
    }
  };

  const scriptText = generateAndroidSetupScript(hostOS, ramTier, companionName);
  const modelRec = RAM_TIER_MODELS[ramTier];

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(scriptText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  const handleDownloadScript = () => {
    const ext = hostOS === 'windows' ? 'ps1' : 'sh';
    const blob = new Blob([scriptText], {type: 'text/plain;charset=utf-8'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `setup-${companionName.toLowerCase().replace(/[^a-z0-9]/g, '') || 'aria'}-android.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleTestProvider = async () => {
    setTesting(true);
    setProviderStatus(null);
    try {
      const res = await apiFetch('/api/providers/test', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(modelProvider),
      });
      const data = (await res.json()) as ProviderStatus;
      setProviderStatus(data);
    } catch (err) {
      setProviderStatus({
        ok: false,
        provider: modelProvider.provider,
        endpointUrl: modelProvider.endpointUrl,
        latencyMs: 0,
        availableModels: [],
        activeModel: modelProvider.modelName,
        message: err instanceof Error ? err.message : 'Unable to connect to model endpoint.',
      });
    } finally {
      setTesting(false);
    }
  };

  const switchProviderType = (type: ModelProviderType) => {
    const def = DEFAULT_MODEL_PROVIDERS[type];
    onUpdateModelProvider({
      ...def,
      fallbackToGemini: type !== 'gemini',
    });
    setProviderStatus(null);
  };

  return (
    <div className="quiet-scroll h-full overflow-y-auto px-5 py-6 space-y-8 pb-24 lg:pb-8">
      {/* 1. Interchangeable AI Model Provider Engine */}
      <section className="space-y-4">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-[#141822] text-[#e2a66e]">
            <Cpu className="h-5 w-5" />
          </div>
          <div>
            <h2 className="font-display text-xl font-medium tracking-tight text-[#f3f1ec]">
              Interchangeable Model Provider
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-[#9da3b0]">
              Decouple {companionName} from any single cloud backend. Toggle between Google Gemini,
              local Ollama, LM Studio, or custom OpenAI-compatible model endpoints.
            </p>
          </div>
        </div>

        {/* Provider Switcher Tabs */}
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {(
            [
              {id: 'gemini', label: 'Gemini Cloud', note: 'Fast & Multimodal'},
              {id: 'ollama', label: 'Local Ollama', note: 'localhost:11434'},
              {id: 'lmstudio', label: 'LM Studio', note: 'localhost:1234'},
              {id: 'openai-compatible', label: 'Custom API', note: 'vLLM / LocalAI'},
            ] as const
          ).map((item) => {
            const active = modelProvider.provider === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => switchProviderType(item.id)}
                className={`rounded-xl border p-3 text-left transition ${
                  active
                    ? 'border-[#e2a66e] bg-[#222837]'
                    : 'border-white/[0.08] bg-[#12151d] hover:border-white/20'
                }`}
              >
                <div className="text-xs font-semibold text-[#f3f1ec]">{item.label}</div>
                <div className="text-[10px] text-[#8d93a1]">{item.note}</div>
              </button>
            );
          })}
        </div>

        {/* Provider Configuration Card */}
        <div className="space-y-3.5 rounded-2xl border border-white/[0.08] bg-[#141822] p-4.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-[#e2a66e]">
              Configuration: {modelProvider.provider}
            </span>
            <button
              type="button"
              onClick={handleTestProvider}
              disabled={testing}
              className="inline-flex min-h-[30px] items-center gap-1.5 rounded-lg bg-white/10 px-3 text-xs font-medium text-[#f3f1ec] hover:bg-white/15 disabled:opacity-50"
            >
              {testing ? <RefreshCw className="h-3 w-3 animate-spin" /> : <Zap className="h-3 w-3 text-[#e2a66e]" />}
              {testing ? 'Testing…' : 'Test Connection'}
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="text-[11px] text-[#9da3b0]">Active Model Identifier</span>
              <input
                type="text"
                value={modelProvider.modelName}
                onChange={(e) => onUpdateModelProvider({...modelProvider, modelName: e.target.value})}
                placeholder="e.g. llama3.2, mistral, gemini-3.5-flash-lite"
                className="mt-1 h-[38px] w-full rounded-xl border border-white/10 bg-[#10131a] px-3 text-xs text-[#f3f1ec] outline-none focus:border-[#e2a66e]/60"
              />
            </label>

            {modelProvider.provider !== 'gemini' && (
              <label className="block">
                <span className="text-[11px] text-[#9da3b0]">Endpoint Base URL</span>
                <input
                  type="text"
                  value={modelProvider.endpointUrl}
                  onChange={(e) =>
                    onUpdateModelProvider({...modelProvider, endpointUrl: e.target.value})
                  }
                  placeholder="e.g. http://localhost:11434"
                  className="mt-1 h-[38px] w-full rounded-xl border border-white/10 bg-[#10131a] px-3 text-xs text-[#f3f1ec] outline-none focus:border-[#e2a66e]/60"
                />
              </label>
            )}
          </div>

          {modelProvider.provider !== 'gemini' && (
            <label className="flex items-center justify-between gap-3 pt-1 cursor-pointer">
              <div>
                <div className="text-xs font-medium text-[#f3f1ec]">Auto-fallback to Gemini Cloud</div>
                <div className="text-[11px] text-[#8d93a1]">
                  If local endpoint is unreachable, smoothly reply via Gemini without hanging
                </div>
              </div>
              <input
                type="checkbox"
                checked={modelProvider.fallbackToGemini !== false}
                onChange={(e) =>
                  onUpdateModelProvider({...modelProvider, fallbackToGemini: e.target.checked})
                }
                className="h-4 w-4 accent-[#e2a66e]"
              />
            </label>
          )}

          {/* Test Status Feedback */}
          {providerStatus && (
            <div
              className={`rounded-xl border p-3 text-xs space-y-1.5 ${
                providerStatus.ok
                  ? 'border-emerald-500/30 bg-emerald-950/20 text-emerald-300'
                  : 'border-rose-500/30 bg-rose-950/20 text-rose-300'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="font-semibold flex items-center gap-1.5">
                  {providerStatus.ok ? (
                    <ShieldCheck className="h-4 w-4 text-emerald-400" />
                  ) : (
                    <AlertCircle className="h-4 w-4 text-rose-400" />
                  )}
                  {providerStatus.ok ? 'Connection Verified' : 'Connection Failed'}
                </span>
                {providerStatus.ok && (
                  <span className="font-mono text-[10px] text-emerald-400">
                    {providerStatus.latencyMs}ms
                  </span>
                )}
              </div>
              <p className="text-[11px] leading-relaxed">{providerStatus.message}</p>
              {providerStatus.availableModels.length > 0 && (
                <div className="flex flex-wrap items-center gap-1 pt-1">
                  <span className="text-[10px] text-white/70">Detected models:</span>
                  {providerStatus.availableModels.slice(0, 5).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => onUpdateModelProvider({...modelProvider, modelName: m})}
                      className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] hover:bg-white/20 text-white"
                    >
                      {m}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {/* 2. Scan QR Code to Open on Phone */}
      <section className="space-y-4 border-t border-white/[0.08] pt-7">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-[#141822] text-[#e2a66e]">
            <Smartphone className="h-5 w-5" />
          </div>
          <div>
            <h2 className="font-display text-xl font-medium tracking-tight text-[#f3f1ec]">
              Scan to open on your phone
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-[#9da3b0]">
              Point your Android camera at this code to open {companionName} directly, then install
              it to your home screen.
            </p>
          </div>
        </div>

        <div className="flex flex-col items-center gap-4 rounded-2xl border border-white/[0.08] bg-[#141822] p-5 sm:flex-row sm:items-center">
          <div className="shrink-0 overflow-hidden rounded-xl bg-[#f3f1ec] p-2.5">
            <QRCodeSVG
              value={mobileUrl}
              size={148}
              level="M"
              marginSize={1}
              bgColor="#f3f1ec"
              fgColor="#0b0d12"
            />
          </div>
          <div className="min-w-0 flex-1 space-y-3 text-center sm:text-left">
            <p className="break-all font-mono text-[11px] leading-relaxed text-[#c3c8d4]">
              {mobileUrl}
            </p>
            <button
              type="button"
              onClick={handleCopyLink}
              className="inline-flex min-h-[40px] items-center justify-center gap-2 rounded-xl border border-white/12 bg-[#0e1118] px-4 text-xs font-medium text-[#f3f1ec] transition hover:border-[#e2a66e]/50 hover:text-[#e2a66e] whitespace-nowrap shrink-0"
            >
              {linkCopied ? (
                <Check className="h-3.5 w-3.5 text-[#e2a66e]" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              {linkCopied ? 'Link copied' : 'Copy link'}
            </button>
          </div>
        </div>
      </section>

      {/* 3. 3D VRM Avatar Customization */}
      <section className="space-y-4 border-t border-white/[0.08] pt-7">
        <h2 className="font-display text-xl font-medium tracking-tight text-[#f3f1ec]">
          3D VRM Character
        </h2>
        <p className="text-xs leading-relaxed text-[#9da3b0]">
          Load any custom .vrm humanoid character with eye tracking, lip-sync speech, and real-time
          lighting.
        </p>

        <input
          ref={fileRef}
          type="file"
          accept=".vrm"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onSelectVrmFile(f);
          }}
        />

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-white/12 bg-[#141822] px-4 text-xs font-medium text-[#f3f1ec] transition hover:border-white/25 whitespace-nowrap shrink-0"
          >
            <Upload className="h-3.5 w-3.5" />
            {vrmFileName ? `Loaded: ${vrmFileName}` : 'Choose .vrm file'}
          </button>

          <button
            type="button"
            onClick={() => onSetAvatarMode(avatarMode === 'vrm' ? 'portrait' : 'vrm')}
            className="min-h-[44px] px-3 text-xs font-medium text-[#9da3b0] transition hover:text-[#f3f1ec] whitespace-nowrap shrink-0"
          >
            Switch to {avatarMode === 'vrm' ? 'Portrait' : '3D VRM'}
          </button>
        </div>
      </section>

      {/* 4. Automated Offline Android Project Builder */}
      <section className="space-y-4 border-t border-white/[0.08] pt-7">
        <div>
          <h2 className="font-display text-xl font-medium tracking-tight text-[#f3f1ec]">
            Offline Android project builder
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-[#9da3b0]">
            Want the standalone sideloaded Android APK that runs completely offline on your phone’s
            chip? Pick your computer OS and phone RAM to download a ready-to-run setup script.
          </p>
        </div>

        <div className="grid grid-cols-2 gap-1 rounded-xl border border-white/[0.06] bg-[#12151d] p-1">
          <button
            type="button"
            onClick={() => setHostOS('windows')}
            className={`min-h-[38px] rounded-lg text-xs font-medium transition whitespace-nowrap shrink-0 ${
              hostOS === 'windows'
                ? 'bg-[#f3f1ec] text-[#0b0d12]'
                : 'text-[#9da3b0] hover:text-[#f3f1ec]'
            }`}
          >
            Windows PowerShell
          </button>
          <button
            type="button"
            onClick={() => setHostOS('mac')}
            className={`min-h-[38px] rounded-lg text-xs font-medium transition whitespace-nowrap shrink-0 ${
              hostOS === 'mac'
                ? 'bg-[#f3f1ec] text-[#0b0d12]'
                : 'text-[#9da3b0] hover:text-[#f3f1ec]'
            }`}
          >
            macOS / Linux
          </button>
        </div>

        <div>
          <span className="text-xs font-medium text-[#c3c8d4]">Your Android phone RAM</span>
          <div className="mt-2 grid grid-cols-3 gap-1 rounded-xl border border-white/[0.06] bg-[#12151d] p-1">
            {(['8gb', '12gb', '16gb'] as PhoneRamTier[]).map((tier) => (
              <button
                key={tier}
                type="button"
                onClick={() => setRamTier(tier)}
                className={`min-h-[38px] rounded-lg text-xs font-medium uppercase transition tabular-nums whitespace-nowrap shrink-0 ${
                  ramTier === tier
                    ? 'bg-[#f3f1ec] text-[#0b0d12]'
                    : 'text-[#9da3b0] hover:text-[#f3f1ec]'
                }`}
              >
                {tier}
              </button>
            ))}
          </div>
          <p className="mt-2 text-xs text-[#9da3b0]">
            Recommended model: <span className="text-[#f3f1ec]">{modelRec.label}</span> ({modelRec.size}).{' '}
            {modelRec.notes}
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={handleDownloadScript}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-[#f3f1ec] px-4 text-xs font-semibold text-[#0b0d12] transition hover:bg-white whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5" />
            Download {hostOS === 'windows' ? '.ps1 script' : '.sh script'}
          </button>
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-white/12 bg-[#141822] px-4 text-xs font-medium text-[#f3f1ec] transition hover:border-white/25 whitespace-nowrap shrink-0"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-[#e2a66e]" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? 'Copied' : 'Copy script'}
          </button>
        </div>

        <pre className="quiet-scroll max-h-60 overflow-auto rounded-xl border border-white/[0.08] bg-[#0a0c10] p-4 font-mono text-[11px] leading-relaxed text-[#b8becb]">
          <code>{scriptText}</code>
        </pre>
      </section>
    </div>
  );
}
