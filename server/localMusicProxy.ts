import {validatePublicHttpUrl} from './webLearner';

const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const POLL_INTERVAL_MS = 2500;
const GENERATION_TIMEOUT_MS = 180000;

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
          ? row.error.slice(0, 200)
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

async function readBoundedBuffer(res: Response): Promise<Buffer> {
  const lenHeader = Number(res.headers.get('content-length') || 0);
  if (lenHeader > MAX_AUDIO_BYTES) {
    throw new Error('Generated audio exceeded the 25 MB proxy limit.');
  }
  const reader = res.body?.getReader();
  if (!reader) {
    const arr = Buffer.from(await res.arrayBuffer());
    if (arr.length > MAX_AUDIO_BYTES) {
      throw new Error('Generated audio exceeded the 25 MB proxy limit.');
    }
    return arr;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const {done, value} = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_AUDIO_BYTES) {
      await reader.cancel();
      throw new Error('Generated audio exceeded the 25 MB proxy limit.');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

async function resolveSafeSameOriginUrl(baseUrl: URL, filePath: string): Promise<string> {
  const candidate = filePath.startsWith('http')
    ? new URL(filePath)
    : new URL(filePath.startsWith('/') ? filePath : `/${filePath}`, baseUrl.origin);
  if (candidate.origin !== baseUrl.origin) {
    throw new Error('Music server returned an audio URL on a different host.');
  }
  await validatePublicHttpUrl(candidate.toString());
  return candidate.toString();
}

export async function checkLocalMusicHealth(
  rawEndpointUrl: string,
  engine: 'acestep' | 'custom'
): Promise<{ok: boolean; latencyMs: number; message: string}> {
  const validated = await validatePublicHttpUrl(rawEndpointUrl);
  const base = validated.toString().replace(/\/+$/, '');
  const target = engine === 'acestep' ? `${base}/health` : base;

  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const res = await fetch(target, {
      method: 'GET',
      redirect: 'error',
      signal: controller.signal,
    });
    const latencyMs = Date.now() - started;
    if (res.ok || (engine === 'custom' && res.status === 405)) {
      return {
        ok: true,
        latencyMs,
        message:
          engine === 'acestep'
            ? `ACE-Step tunnel reachable (${latencyMs}ms). Ready to generate full songs.`
            : `Custom music tunnel reachable (${latencyMs}ms).`,
      };
    }
    return {
      ok: false,
      latencyMs,
      message: `Tunnel server replied with HTTP ${res.status}.`,
    };
  } catch (err) {
    const latencyMs = Date.now() - started;
    return {
      ok: false,
      latencyMs,
      message:
        err instanceof Error && err.name === 'AbortError'
          ? 'Connection timed out after 7s.'
          : 'Could not reach that public tunnel URL.',
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function generateViaLocalMusicProxy(params: {
  endpointUrl: string;
  engine: 'acestep' | 'custom';
  prompt: string;
  lyrics: string;
  durationSeconds: number;
}): Promise<{buffer: Buffer; mimeType: string}> {
  const validated = await validatePublicHttpUrl(params.endpointUrl);
  const base = validated.toString().replace(/\/+$/, '');
  const durationSeconds = Math.max(15, Math.min(240, Math.round(params.durationSeconds || 60)));

  if (params.engine === 'acestep') {
    const submitController = new AbortController();
    const submitTimer = setTimeout(() => submitController.abort(), 15000);
    let submitRes: Response;
    try {
      submitRes = await fetch(`${base}/release_task`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        redirect: 'error',
        signal: submitController.signal,
        body: JSON.stringify({
          prompt: params.prompt,
          lyrics: params.lyrics,
          audio_duration: durationSeconds,
          use_format: false,
        }),
      });
    } finally {
      clearTimeout(submitTimer);
    }

    if (!submitRes.ok) {
      const errText = await submitRes.text().catch(() => '');
      throw new Error(errText.slice(0, 200) || `ACE-Step returned HTTP ${submitRes.status}.`);
    }

    const submitJson = (await submitRes.json()) as Record<string, unknown>;
    const taskId = extractTaskId(submitJson);
    if (!taskId) {
      throw new Error('ACE-Step tunnel did not return a task ID.');
    }

    const deadline = Date.now() + GENERATION_TIMEOUT_MS;
    let filePath = '';
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
      const pollController = new AbortController();
      const pollTimer = setTimeout(() => pollController.abort(), 10000);
      try {
        let pollRes = await fetch(`${base}/query_result`, {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          redirect: 'error',
          signal: pollController.signal,
          body: JSON.stringify({task_id_list: [taskId]}),
        });
        if (pollRes.status === 400 || pollRes.status === 422) {
          pollRes = await fetch(`${base}/query_result`, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            redirect: 'error',
            signal: pollController.signal,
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
      } finally {
        clearTimeout(pollTimer);
      }
    }

    if (!filePath) {
      throw new Error('ACE-Step timed out while rendering. Try a shorter duration (30s or 60s).');
    }

    const safeAudioUrl = await resolveSafeSameOriginUrl(validated, filePath);
    const dlController = new AbortController();
    const dlTimer = setTimeout(() => dlController.abort(), 25000);
    try {
      const audioRes = await fetch(safeAudioUrl, {
        method: 'GET',
        redirect: 'error',
        signal: dlController.signal,
      });
      if (!audioRes.ok) {
        throw new Error(`Could not download generated song (HTTP ${audioRes.status}).`);
      }
      const buffer = await readBoundedBuffer(audioRes);
      const rawType = (audioRes.headers.get('content-type') || 'audio/mpeg').split(';')[0].trim();
      return {
        buffer,
        mimeType: rawType.startsWith('audio/') ? rawType : 'audio/mpeg',
      };
    } finally {
      clearTimeout(dlTimer);
    }
  }

  // Custom API (DiffRhythm / YuE / custom REST bridge)
  const targetUrl =
    validated.pathname && validated.pathname !== '/' ? base : `${base}/generate`;
  const customController = new AbortController();
  const customTimer = setTimeout(() => customController.abort(), GENERATION_TIMEOUT_MS);
  try {
    const res = await fetch(targetUrl, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      redirect: 'error',
      signal: customController.signal,
      body: JSON.stringify({
        prompt: params.prompt,
        lyrics: params.lyrics,
        duration: durationSeconds,
      }),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(errText.slice(0, 200) || `Custom music API returned HTTP ${res.status}.`);
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (contentType.startsWith('audio/') || contentType.includes('octet-stream')) {
      const buffer = await readBoundedBuffer(res);
      return {
        buffer,
        mimeType: contentType.startsWith('audio/') ? contentType.split(';')[0] : 'audio/mpeg',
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
      const cleaned = b64.includes(',') ? b64.split(',')[1] : b64;
      const buffer = Buffer.from(cleaned, 'base64');
      if (buffer.length > MAX_AUDIO_BYTES) {
        throw new Error('Generated audio exceeded the 25 MB proxy limit.');
      }
      const mime = (json.mimeType || json.mime_type || 'audio/mpeg').split(';')[0];
      return {buffer, mimeType: mime.startsWith('audio/') ? mime : 'audio/mpeg'};
    }
    const returnedUrl = json.audioUrl || json.audio_url;
    if (returnedUrl) {
      const safeAudioUrl = await resolveSafeSameOriginUrl(validated, returnedUrl);
      const audioRes = await fetch(safeAudioUrl, {
        method: 'GET',
        redirect: 'error',
        signal: customController.signal,
      });
      if (!audioRes.ok) {
        throw new Error(`Could not download audio from custom API (HTTP ${audioRes.status}).`);
      }
      const buffer = await readBoundedBuffer(audioRes);
      const rawType = (audioRes.headers.get('content-type') || 'audio/mpeg').split(';')[0].trim();
      return {buffer, mimeType: rawType.startsWith('audio/') ? rawType : 'audio/mpeg'};
    }
    throw new Error('Custom API response did not include audio bytes, audio_base64, or audioUrl.');
  } finally {
    clearTimeout(customTimer);
  }
}
