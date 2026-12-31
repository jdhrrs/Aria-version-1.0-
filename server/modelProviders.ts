import {GoogleGenAI} from '@google/genai';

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

export const DEFAULT_PROVIDER_CONFIGS: Record<ModelProviderType, ModelProviderConfig> = {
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

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {'User-Agent': 'aistudio-build'},
    timeout: 15000,
    retryOptions: {attempts: 2, initialDelay: 0.4, maxDelay: 1.2},
  },
});

const CHAT_REQUEST_OPTIONS = {
  timeout_ms: 15000,
  retries: {
    strategy: 'attempt-count-backoff' as const,
    maxRetries: 1,
    backoff: {
      initialInterval: 300,
      maxInterval: 1000,
      exponent: 2,
      maxElapsedTime: 2500,
    },
    retryConnectionErrors: true,
  },
};

/**
 * Pings and discovers models from local or cloud endpoints.
 */
export async function testProviderConnection(
  config: Partial<ModelProviderConfig>
): Promise<ProviderStatus> {
  const provider: ModelProviderType = config.provider || 'gemini';
  const start = Date.now();

  if (provider === 'gemini') {
    const hasKey = Boolean(process.env.GEMINI_API_KEY);
    return {
      ok: hasKey,
      provider: 'gemini',
      endpointUrl: 'https://generativelanguage.googleapis.com',
      latencyMs: Date.now() - start,
      availableModels: ['gemini-3.5-flash-lite', 'gemini-2.5-flash', 'gemini-2.5-pro'],
      activeModel: config.modelName || 'gemini-3.5-flash-lite',
      message: hasKey
        ? 'Connected to Google Gemini API (Cloud)'
        : 'Missing GEMINI_API_KEY environment variable.',
    };
  }

  const baseEndpoint = (config.endpointUrl || (provider === 'ollama' ? 'http://localhost:11434' : 'http://localhost:1234/v1')).replace(/\/+$/, '');

  if (provider === 'ollama') {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
      const res = await fetch(`${baseEndpoint}/api/tags`, {
        signal: controller.signal,
        headers: {Accept: 'application/json'},
      });
      clearTimeout(timer);
      const latencyMs = Date.now() - start;

      if (!res.ok) {
        return {
          ok: false,
          provider: 'ollama',
          endpointUrl: baseEndpoint,
          latencyMs,
          availableModels: [],
          activeModel: config.modelName || 'llama3.2',
          message: `Ollama returned HTTP ${res.status}. Ensure Ollama daemon is running.`,
        };
      }

      const data = (await res.json()) as {models?: Array<{name?: string; model?: string}>};
      const modelNames = (data.models ?? [])
        .map((m) => m.name || m.model || '')
        .filter(Boolean);

      return {
        ok: true,
        provider: 'ollama',
        endpointUrl: baseEndpoint,
        latencyMs,
        availableModels: modelNames.length > 0 ? modelNames : ['llama3.2', 'mistral', 'phi3'],
        activeModel: config.modelName || modelNames[0] || 'llama3.2',
        message: `Connected to local Ollama (${modelNames.length} models installed).`,
      };
    } catch (err) {
      clearTimeout(timer);
      return {
        ok: false,
        provider: 'ollama',
        endpointUrl: baseEndpoint,
        latencyMs: Date.now() - start,
        availableModels: [],
        activeModel: config.modelName || 'llama3.2',
        message:
          'Could not connect to Ollama at that address. Run "ollama serve" or check your network/port.',
      };
    }
  }

  // LM Studio / OpenAI-compatible endpoint: probe /v1/models or /models
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const modelsUrl = baseEndpoint.endsWith('/v1') ? `${baseEndpoint}/models` : `${baseEndpoint}/v1/models`;
    const headers: Record<string, string> = {Accept: 'application/json'};
    if (config.apiKey) {
      headers.Authorization = `Bearer ${config.apiKey}`;
    }

    const res = await fetch(modelsUrl, {
      signal: controller.signal,
      headers,
    });
    clearTimeout(timer);
    const latencyMs = Date.now() - start;

    if (!res.ok) {
      return {
        ok: false,
        provider,
        endpointUrl: baseEndpoint,
        latencyMs,
        availableModels: [],
        activeModel: config.modelName || 'local-model',
        message: `Server returned HTTP ${res.status}. Check API path and key.`,
      };
    }

    const data = (await res.json()) as {data?: Array<{id?: string}>};
    const modelNames = (data.data ?? []).map((m) => m.id || '').filter(Boolean);

    return {
      ok: true,
      provider,
      endpointUrl: baseEndpoint,
      latencyMs,
      availableModels: modelNames.length > 0 ? modelNames : ['local-model'],
      activeModel: config.modelName || modelNames[0] || 'local-model',
      message: `Connected to ${provider === 'lmstudio' ? 'LM Studio' : 'OpenAI-compatible server'} (${modelNames.length} models detected).`,
    };
  } catch (err) {
    clearTimeout(timer);
    return {
      ok: false,
      provider,
      endpointUrl: baseEndpoint,
      latencyMs: Date.now() - start,
      availableModels: [],
      activeModel: config.modelName || 'local-model',
      message: `Could not reach ${baseEndpoint}. Verify the local server is listening.`,
    };
  }
}

/**
 * Universal chat completion that runs against Gemini, local Ollama, or LM Studio.
 */
export async function runProviderChat(params: {
  config: Partial<ModelProviderConfig>;
  systemInstruction: string;
  history: Array<{role: 'user' | 'assistant'; text: string}>;
  message: string;
  images?: Array<{mimeType: string; data: string}>;
  tools?: Array<{name: string; description: string; parameters: unknown}>;
}): Promise<{
  text: string;
  usedProvider: ModelProviderType;
  usedModel: string;
}> {
  const provider: ModelProviderType = params.config.provider || 'gemini';
  const modelName = params.config.modelName || (provider === 'gemini' ? 'gemini-3.5-flash-lite' : 'llama3.2');
  const safeImages = Array.isArray(params.images) ? params.images.slice(0, 3) : [];

  // Fallback helper
  const tryGeminiFallback = async () => {
    const userContent: Array<
      | {type: 'text'; text: string}
      | {type: 'image'; mime_type: string; data: string}
    > = [
      ...safeImages.map((img) => ({
        type: 'image' as const,
        mime_type: img.mimeType,
        data: img.data,
      })),
      {type: 'text' as const, text: params.message.trim().slice(0, 2000)},
    ];

    const conversationInput = [
      ...params.history.map((item) => ({
        type: item.role === 'user' ? ('user_input' as const) : ('model_output' as const),
        content: [{type: 'text' as const, text: item.text.trim().slice(0, 2000)}],
      })),
      {
        type: 'user_input' as const,
        content: userContent,
      },
    ];

    const interaction = await ai.interactions.create(
      {
        model: 'gemini-3.5-flash-lite',
        input: conversationInput as Parameters<typeof ai.interactions.create>[0]['input'],
        system_instruction: params.systemInstruction,
        generation_config: {thinking_level: safeImages.length > 0 ? 'low' : 'minimal'},
        store: false,
      },
      CHAT_REQUEST_OPTIONS
    );
    return {
      text: interaction.output_text ?? '',
      usedProvider: 'gemini' as ModelProviderType,
      usedModel: 'gemini-3.5-flash-lite',
    };
  };

  if (provider === 'gemini') {
    return tryGeminiFallback();
  }

  const endpoint = (params.config.endpointUrl || (provider === 'ollama' ? 'http://localhost:11434' : 'http://localhost:1234/v1')).replace(/\/+$/, '');

  // Local Ollama
  if (provider === 'ollama') {
    try {
      const messages = [
        {role: 'system', content: params.systemInstruction},
        ...params.history.map((m) => ({role: m.role, content: m.text})),
        safeImages.length > 0
          ? {role: 'user', content: params.message, images: safeImages.map((img) => img.data)}
          : {role: 'user', content: params.message},
      ];

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20000);

      const res = await fetch(`${endpoint}/api/chat`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          model: modelName,
          messages,
          stream: false,
          options: {temperature: 0.7},
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (!res.ok) {
        throw new Error(`Ollama returned status ${res.status}`);
      }

      const data = (await res.json()) as {message?: {content?: string}};
      const outText = data.message?.content?.trim() || '';
      if (!outText) throw new Error('Empty response from Ollama.');

      return {
        text: outText,
        usedProvider: 'ollama',
        usedModel: modelName,
      };
    } catch (err) {
      if (params.config.fallbackToGemini) {
        return tryGeminiFallback();
      }
      throw new Error(`Local Ollama error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // LM Studio / OpenAI-compatible
  try {
    const chatUrl = endpoint.endsWith('/v1') ? `${endpoint}/chat/completions` : `${endpoint}/v1/chat/completions`;
    const messages = [
      {role: 'system', content: params.systemInstruction},
      ...params.history.map((m) => ({role: m.role, content: m.text})),
      safeImages.length > 0
        ? {
            role: 'user',
            content: [
              {type: 'text', text: params.message},
              ...safeImages.map((img) => ({
                type: 'image_url',
                image_url: {url: `data:${img.mimeType};base64,${img.data}`},
              })),
            ],
          }
        : {role: 'user', content: params.message},
    ];

    const headers: Record<string, string> = {'Content-Type': 'application/json'};
    if (params.config.apiKey) {
      headers.Authorization = `Bearer ${params.config.apiKey}`;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);

    const res = await fetch(chatUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: modelName,
        messages,
        temperature: 0.7,
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!res.ok) {
      throw new Error(`Local OpenAI endpoint returned status ${res.status}`);
    }

    const data = (await res.json()) as {
      choices?: Array<{message?: {content?: string}}>;
    };
    const outText = data.choices?.[0]?.message?.content?.trim() || '';
    if (!outText) throw new Error('Empty response from model endpoint.');

    return {
      text: outText,
      usedProvider: provider,
      usedModel: modelName,
    };
  } catch (err) {
    if (params.config.fallbackToGemini) {
      return tryGeminiFallback();
    }
    throw new Error(`Model provider error: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * Universal JSON synthesizer that runs against Gemini or local model endpoints.
 */
export async function runProviderSynthesizer(params: {
  config: Partial<ModelProviderConfig>;
  systemInstruction: string;
  inputPrompt: string;
}): Promise<string> {
  const provider: ModelProviderType = params.config.provider || 'gemini';

  const tryGemini = async () => {
    const interaction = await ai.interactions.create(
      {
        model: 'gemini-3.5-flash-lite',
        input: params.inputPrompt,
        system_instruction: params.systemInstruction,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
        },
        generation_config: {thinking_level: 'minimal'},
        store: false,
      },
      CHAT_REQUEST_OPTIONS
    );
    return (interaction.output_text ?? '').trim();
  };

  if (provider === 'gemini') {
    return tryGemini();
  }

  const endpoint = (params.config.endpointUrl || (provider === 'ollama' ? 'http://localhost:11434' : 'http://localhost:1234/v1')).replace(/\/+$/, '');

  if (provider === 'ollama') {
    try {
      const res = await fetch(`${endpoint}/api/generate`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          model: params.config.modelName || 'llama3.2',
          system: params.systemInstruction,
          prompt: params.inputPrompt,
          format: 'json',
          stream: false,
        }),
      });
      if (!res.ok) throw new Error(`Ollama returned status ${res.status}`);
      const data = (await res.json()) as {response?: string};
      return (data.response ?? '').trim();
    } catch {
      return tryGemini();
    }
  }

  // LM Studio / OpenAI-compatible
  try {
    const chatUrl = endpoint.endsWith('/v1') ? `${endpoint}/chat/completions` : `${endpoint}/v1/chat/completions`;
    const res = await fetch(chatUrl, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        model: params.config.modelName || 'local-model',
        messages: [
          {role: 'system', content: `${params.systemInstruction} Output valid JSON only.`},
          {role: 'user', content: params.inputPrompt},
        ],
        response_format: {type: 'json_object'},
      }),
    });
    if (!res.ok) throw new Error(`Status ${res.status}`);
    const data = (await res.json()) as {choices?: Array<{message?: {content?: string}}>;};
    return (data.choices?.[0]?.message?.content ?? '').trim();
  } catch {
    return tryGemini();
  }
}
