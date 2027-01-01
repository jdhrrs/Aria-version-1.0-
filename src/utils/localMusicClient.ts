import {apiFetch} from '../lib/apiClient';
import type {LocalMusicConfig, LocalMusicEngine} from '../types';

export interface LocalMusicHealthResult {
  ok: boolean;
  latencyMs: number;
  engine: LocalMusicEngine;
  mode: 'direct' | 'proxy';
  message: string;
}

export interface LocalMusicSongResult {
  blob: Blob;
  mimeType: string;
  durationSeconds: number;
}

export const DEFAULT_LOCAL_MUSIC_CONFIG: LocalMusicConfig = {
  engine: 'synth',
  endpointUrl: 'http://localhost:8001',
  durationSeconds: 60,
};

export function normalizeEndpointUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new Error('Please enter your local GPU music server URL.');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Please enter a valid URL starting with http:// or https://.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are supported.');
  }
  return trimmed;
}

export function isLocalNetworkUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local')
    ) {
      return true;
    }
    if (/^10\./.test(host) || /^192\.168\./.test(host)) return true;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
    return false;
  } catch {
    return false;
  }
}

function getHelpfulDirectNetworkError(endpointUrl: string, err: unknown): string {
  const isPageHttps = typeof window !== 'undefined' && window.location.protocol === 'https:';
  const isTargetHttp = endpointUrl.toLowerCase().startsWith('http://');
  if (isPageHttps && isTargetHttp) {
    return 'Your browser blocked http://localhost from this HTTPS page. Run `cloudflared tunnel --url http://localhost:8001` on your PC and paste the https:// tunnel URL here (or run Aria locally).';
  }
  const detail = err instanceof Error ? err.message : '';
  if (/failed to fetch|networkerror|load failed/i.test(detail)) {
    return `Could not reach ${endpointUrl}. Make sure the server is running (CORS enabled), or use a Cloudflare/ngrok https:// tunnel URL.`;
  }
  return detail || `Could not connect to ${endpointUrl}.`;
}

function resolveAceStepAudioUrl(baseUrl: string, filePath: string): string {
  const base = new URL(baseUrl);
  const candidate = filePath.startsWith('http')
    ? new URL(filePath)
    : new URL(filePath.startsWith('/') ? filePath : `/${filePath}`, base.origin);
  if (candidate.origin !== base.origin) {
    throw new Error('Server returned an unexpected audio download host.');
  }
  return candidate.toString();
}

function extractTaskId(payload: Record<string, unknown>): string | null {
  const direct = payload.task_id;
  if (typeof direct === 'string' && direct.trim()) return direct.trim();
  const data = payload.data;
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const nested = (data as Record<string, unknown>).task_id;
    if (typeof nested === 'string' && nested.trim()) return nested.trim();
  }
  return null;
}

function extractAceStepResult(payload: unknown): {
  status: 'pending' | 'done' | 'failed';
  file?: string;
  error?: string;
} {
  const root = payload as Record<string, unknown> | null;
  const rows = Array.isArray(root?.data)
    ? root.data
    : Array.isArray(payload)
      ? payload
      : [];
  const row = rows[0] as Record<string, unknown> | undefined;
  if (!row) return {status: 'pending'};

  const rowStatus = Number(row.status);
  if (rowStatus === 2) {
    return {
      status: 'failed',
      error:
        typeof row.error === 'string' && row.error.trim()
          ? row.error
          : 'ACE-Step reported a generation failure.',
    };
  }

  let parsedResult: unknown = row.result;
  if (typeof parsedResult === 'string') {
    try {
      parsedResult = JSON.parse(parsedResult);
    } catch {
      parsedResult = null;
    }
  }

  if (Array.isArray(parsedResult) && parsedResult.length > 0) {
    const first = parsedResult[0] as Record<string, unknown>;
    const file =
      typeof first.file === 'string'
        ? first.file
        : typeof first.url === 'string'
          ? first.url
          : '';
    if (file && (rowStatus === 1 || Number(first.status) === 1 || Number.isNaN(rowStatus))) {
      return {status: 'done', file};
    }
  }

  if (rowStatus === 1 && typeof row.file === 'string' && row.file.trim()) {
    return {status: 'done', file: row.file};
  }

  return {status: 'pending'};
}

function base64ToBlob(base64: string, mimeType: string): Blob {
  const cleaned = base64.includes(',') ? base64.split(',')[1] : base64;
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], {type: mimeType});
}

export async function testLocalMusicConnection(
  config: LocalMusicConfig
): Promise<LocalMusicHealthResult> {
  const started = performance.now();
  let endpointUrl: string;
  try {
    endpointUrl = normalizeEndpointUrl(config.endpointUrl);
  } catch (err) {
    return {
      ok: false,
      latencyMs: 0,
      engine: config.engine,
      mode: 'direct',
      message: err instanceof Error ? err.message : 'Invalid server URL.',
    };
  }

  // Public HTTPS tunnel URLs go through the server proxy to avoid browser CORS blocks
  if (!isLocalNetworkUrl(endpointUrl)) {
    try {
      const res = await apiFetch('/api/studio/local/health', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({endpointUrl, engine: config.engine}),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        latencyMs?: number;
        message?: string;
        error?: string;
      };
      return {
        ok: Boolean(res.ok && data.ok),
        latencyMs: data.latencyMs ?? Math.round(performance.now() - started),
        engine: config.engine,
        mode: 'proxy',
        message: data.message || data.error || 'Could not verify tunnel server.',
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Math.round(performance.now() - started),
        engine: config.engine,
        mode: 'proxy',
        message: err instanceof Error ? err.message : 'Health check failed.',
      };
    }
  }

  // Local / LAN addresses are tested directly from the user's own browser
  const probeUrl =
    config.engine === 'acestep' ? `${endpointUrl}/health` : endpointUrl;
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 5000);
    const res = await fetch(probeUrl, {
      method: config.engine === 'acestep' ? 'GET' : 'GET',
      signal: controller.signal,
    });
    window.clearTimeout(timer);
    const latencyMs = Math.round(performance.now() - started);
    if (res.ok || (config.engine === 'custom' && res.status === 405)) {
      return {
        ok: true,
        latencyMs,
        engine: config.engine,
        mode: 'direct',
        message:
          config.engine === 'acestep'
            ? `ACE-Step server reachable (${latencyMs}ms). Ready to generate full songs.`
            : `Custom music API reachable (${latencyMs}ms).`,
      };
    }
    return {
      ok: false,
      latencyMs,
      engine: config.engine,
      mode: 'direct',
      message: `Server replied with HTTP ${res.status}. Check that the API mode is running.`,
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Math.round(performance.now() - started),
      engine: config.engine,
      mode: 'direct',
      message: getHelpfulDirectNetworkError(endpointUrl, err),
    };
  }
}

export async function generateLocalGpuSong(
  config: LocalMusicConfig,
  params: {
    prompt: string;
    lyrics: string;
    onProgress?: (stage: string) => void;
  }
): Promise<LocalMusicSongResult> {
  const endpointUrl = normalizeEndpointUrl(config.endpointUrl);
  const durationSeconds = Math.max(15, Math.min(240, Math.round(config.durationSeconds || 60)));

  if (!isLocalNetworkUrl(endpointUrl)) {
    params.onProgress?.(
      config.engine === 'acestep'
        ? 'Sending song request to your GPU tunnel…'
        : 'Calling your custom music API…'
    );
    const res = await apiFetch('/api/studio/local/generate', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        endpointUrl,
        engine: config.engine,
        prompt: params.prompt,
        lyrics: params.lyrics,
        durationSeconds,
      }),
    });
    if (!res.ok) {
      const errData = (await res.json().catch(() => ({}))) as {error?: string};
      throw new Error(errData.error || `GPU server returned HTTP ${res.status}.`);
    }
    const blob = await res.blob();
    return {
      blob,
      mimeType: blob.type || 'audio/mpeg',
      durationSeconds,
    };
  }

  // Direct browser mode for localhost / LAN
  try {
    if (config.engine === 'acestep') {
      params.onProgress?.('Submitting song to ACE-Step 1.5…');
      const submitRes = await fetch(`${endpointUrl}/release_task`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          prompt: params.prompt,
          lyrics: params.lyrics,
          audio_duration: durationSeconds,
          use_format: false,
        }),
      });
      if (!submitRes.ok) {
        const text = await submitRes.text().catch(() => '');
        throw new Error(text.slice(0, 200) || `ACE-Step returned HTTP ${submitRes.status}.`);
      }
      const submitJson = (await submitRes.json()) as Record<string, unknown>;
      const taskId = extractTaskId(submitJson);
      if (!taskId) {
        throw new Error('ACE-Step did not return a task ID.');
      }

      const deadline = Date.now() + 180000;
      let attempt = 0;
      let filePath = '';
      while (Date.now() < deadline) {
        attempt += 1;
        params.onProgress?.(`Rendering sung audio on your GPU… (${attempt * 2.5}s)`);
        await new Promise((r) => window.setTimeout(r, 2500));

        let pollRes = await fetch(`${endpointUrl}/query_result`, {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({task_id_list: [taskId]}),
        });
        if (pollRes.status === 400 || pollRes.status === 422) {
          pollRes = await fetch(`${endpointUrl}/query_result`, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify([taskId]),
          });
        }
        if (!pollRes.ok) continue;

        const pollJson = await pollRes.json();
        const outcome = extractAceStepResult(pollJson);
        if (outcome.status === 'failed') {
          throw new Error(outcome.error || 'ACE-Step failed to render this song.');
        }
        if (outcome.status === 'done' && outcome.file) {
          filePath = outcome.file;
          break;
        }
      }

      if (!filePath) {
        throw new Error('ACE-Step timed out while rendering. Try a shorter duration (30s or 60s).');
      }

      params.onProgress?.('Downloading finished audio…');
      const audioUrl = resolveAceStepAudioUrl(endpointUrl, filePath);
      const audioRes = await fetch(audioUrl);
      if (!audioRes.ok) {
        throw new Error(`Could not download finished song (HTTP ${audioRes.status}).`);
      }
      const blob = await audioRes.blob();
      return {
        blob,
        mimeType: blob.type || 'audio/mpeg',
        durationSeconds,
      };
    }

    // Custom DiffRhythm / YuE / REST bridge
    params.onProgress?.('Generating song on your custom GPU API…');
    const parsed = new URL(endpointUrl);
    const targetUrl =
      parsed.pathname && parsed.pathname !== '/'
        ? endpointUrl
        : `${endpointUrl}/generate`;
    const res = await fetch(targetUrl, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        prompt: params.prompt,
        lyrics: params.lyrics,
        duration: durationSeconds,
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(text.slice(0, 200) || `Custom API returned HTTP ${res.status}.`);
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (contentType.startsWith('audio/') || contentType.includes('octet-stream')) {
      const blob = await res.blob();
      return {
        blob,
        mimeType: contentType.startsWith('audio/') ? contentType.split(';')[0] : 'audio/mpeg',
        durationSeconds,
      };
    }

    const json = (await res.json()) as {
      audioBase64?: string;
      audio_base64?: string;
      audioUrl?: string;
      audio_url?: string;
      mimeType?: string;
      mime_type?: string;
    };
    const b64 = json.audioBase64 || json.audio_base64;
    if (b64) {
      const mime = json.mimeType || json.mime_type || 'audio/mpeg';
      return {blob: base64ToBlob(b64, mime), mimeType: mime, durationSeconds};
    }
    const returnedUrl = json.audioUrl || json.audio_url;
    if (returnedUrl) {
      const safeUrl = resolveAceStepAudioUrl(endpointUrl, returnedUrl);
      const audioRes = await fetch(safeUrl);
      if (!audioRes.ok) {
        throw new Error(`Could not download song from custom API (HTTP ${audioRes.status}).`);
      }
      const blob = await audioRes.blob();
      return {blob, mimeType: blob.type || 'audio/mpeg', durationSeconds};
    }
    throw new Error('Custom API response did not include audio bytes, audio_base64, or audioUrl.');
  } catch (err) {
    if (err instanceof TypeError) {
      throw new Error(getHelpfulDirectNetworkError(endpointUrl, err));
    }
    throw err;
  }
}
