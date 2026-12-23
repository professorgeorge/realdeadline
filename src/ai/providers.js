import {
  EXTRACTION_SYSTEM_PROMPT,
  buildExtractionUserPrompt,
  extractJSONFromText,
  normalizeExtractedPlan,
} from './schema.js';
import { parseAnnouncementLocally } from './localParser.js';

export const DEFAULT_AI_CONFIG = {
  activeProvider: 'local-rules', // 'local-rules' | 'browser-ai' | 'ollama' | 'cloud-api'
  autoFallback: true,
  browserAI: {
    mode: 'prompt-api', // 'prompt-api' | 'webllm'
    webllmModel: 'Llama-3.2-1B-Instruct-q4f16_1-MLC',
  },
  ollama: {
    serverType: 'ollama', // 'ollama' | 'openai-compatible'
    baseUrl: 'http://localhost:11434',
    model: 'llama3.2',
    apiKey: '',
  },
  cloud: {
    vendor: 'openai', // 'openai' | 'gemini' | 'anthropic' | 'openrouter' | 'custom'
    model: 'gpt-4o-mini',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
  },
};

export const CLOUD_VENDOR_DEFAULTS = {
  openai: {
    label: 'OpenAI',
    model: 'gpt-4o-mini',
    baseUrl: 'https://api.openai.com/v1',
  },
  gemini: {
    label: 'Google Gemini',
    model: 'gemini-2.5-flash',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
  },
  anthropic: {
    label: 'Anthropic Claude',
    model: 'claude-3-5-sonnet-latest',
    baseUrl: 'https://api.anthropic.com/v1',
  },
  openrouter: {
    label: 'OpenRouter',
    model: 'openai/gpt-4o-mini',
    baseUrl: 'https://openrouter.ai/api/v1',
  },
  custom: {
    label: 'Custom OpenAI-Compatible',
    model: 'llama-3.3-70b-versatile',
    baseUrl: 'https://api.groq.com/openai/v1',
  },
};

let cachedWebLLMEngine = null;
let cachedWebLLMModel = null;

export function describeActiveProvider(config) {
  switch (config.activeProvider) {
    case 'browser-ai':
      return config.browserAI.mode === 'webllm'
        ? `WebLLM (${config.browserAI.webllmModel.split('-')[0]})`
        : 'Browser AI (Prompt API)';
    case 'ollama':
      return `${config.ollama.serverType === 'ollama' ? 'Ollama' : 'Local AI'} (${config.ollama.model || 'auto'})`;
    case 'cloud-api': {
      const v = CLOUD_VENDOR_DEFAULTS[config.cloud.vendor]?.label || 'Cloud API';
      return `${v} (${config.cloud.model || 'default'})`;
    }
    default:
      return 'Local Parser';
  }
}

/**
 * Inspect browser embedded AI capabilities (Chrome Prompt API & WebGPU).
 */
export async function detectBrowserAICapabilities() {
  const result = {
    promptAPI: 'unavailable',
    promptAPIDetail: '',
    webGPU: Boolean(typeof navigator !== 'undefined' && navigator.gpu),
  };

  try {
    if (typeof window !== 'undefined' && 'LanguageModel' in window && window.LanguageModel?.availability) {
      const status = await window.LanguageModel.availability();
      result.promptAPI = status || 'unavailable';
      result.promptAPIDetail = 'Uses Chrome window.LanguageModel (Gemini Nano).';
    } else if (typeof window !== 'undefined' && window.ai?.languageModel?.capabilities) {
      const caps = await window.ai.languageModel.capabilities();
      result.promptAPI = caps?.available || 'unavailable';
      result.promptAPIDetail = 'Uses legacy window.ai.languageModel API.';
    } else {
      result.promptAPI = 'unavailable';
      result.promptAPIDetail =
        'Enable chrome://flags/#prompt-api-for-gemini-nano in Chrome 131+ or select WebLLM (WebGPU).';
    }
  } catch (err) {
    result.promptAPI = 'unavailable';
    result.promptAPIDetail = err?.message || 'Could not query Prompt API.';
  }

  return result;
}

/**
 * Query local Ollama or OpenAI-compatible server for installed models.
 */
export async function detectLocalModels(ollamaConfig) {
  const base = String(ollamaConfig.baseUrl || 'http://localhost:11434').replace(/\/+$/, '');
  const headers = {};
  if (ollamaConfig.apiKey) headers.Authorization = `Bearer ${ollamaConfig.apiKey}`;

  if (ollamaConfig.serverType === 'ollama') {
    const res = await fetch(`${base}/api/tags`, { headers });
    if (!res.ok) throw new Error(`Ollama returned HTTP ${res.status}`);
    const data = await res.json();
    const models = Array.isArray(data.models) ? data.models.map((m) => m.name) : [];
    return models;
  }

  const v1Base = base.endsWith('/v1') ? base : `${base}/v1`;
  const res = await fetch(`${v1Base}/models`, { headers });
  if (!res.ok) throw new Error(`Local server returned HTTP ${res.status}`);
  const data = await res.json();
  return Array.isArray(data.data) ? data.data.map((m) => m.id) : [];
}

/**
 * Main extraction entrypoint with optional graceful fallback to Local Rules.
 */
export async function extractPlan({ text, imageDataUrl, referenceToday, config, onProgress }) {
  const active = config?.activeProvider || 'local-rules';

  if (active === 'local-rules') {
    const plan = parseAnnouncementLocally(text, referenceToday);
    return { plan, providerUsed: 'Local Parser (No AI)', fallbackUsed: false };
  }

  try {
    let rawResponse = '';
    let providerLabel = describeActiveProvider(config);

    if (active === 'browser-ai') {
      rawResponse = await runBrowserAI(text, referenceToday, config.browserAI, onProgress);
    } else if (active === 'ollama') {
      rawResponse = await runLocalServerAI(text, referenceToday, config.ollama, onProgress);
    } else if (active === 'cloud-api') {
      rawResponse = await runCloudAPI(text, imageDataUrl, referenceToday, config.cloud, onProgress);
    } else {
      throw new Error(`Unknown provider: ${active}`);
    }

    const parsed = extractJSONFromText(rawResponse);
    const plan = normalizeExtractedPlan(parsed);
    return { plan, providerUsed: providerLabel, fallbackUsed: false };
  } catch (err) {
    if (config?.autoFallback && text?.trim()) {
      const plan = parseAnnouncementLocally(text, referenceToday);
      return {
        plan,
        providerUsed: 'Local Parser (fallback)',
        fallbackUsed: true,
        fallbackReason: err?.message || String(err),
      };
    }
    throw err;
  }
}

async function runBrowserAI(text, referenceToday, browserConfig, onProgress) {
  const userPrompt = buildExtractionUserPrompt(text, referenceToday);

  if (browserConfig.mode === 'prompt-api') {
    onProgress?.('Initializing Browser Prompt API…');
    if (typeof window !== 'undefined' && 'LanguageModel' in window) {
      const availability = await window.LanguageModel.availability();
      if (availability === 'unavailable') {
        throw new Error('Browser Prompt API is unavailable in this browser.');
      }
      const session = await window.LanguageModel.create({
        systemPrompt: EXTRACTION_SYSTEM_PROMPT,
      });
      try {
        return await session.prompt(userPrompt);
      } finally {
        session.destroy?.();
      }
    }

    if (typeof window !== 'undefined' && window.ai?.languageModel) {
      const session = await window.ai.languageModel.create({
        systemPrompt: EXTRACTION_SYSTEM_PROMPT,
      });
      try {
        return await session.prompt(userPrompt);
      } finally {
        session.destroy?.();
      }
    }

    throw new Error(
      'Chrome Built-in AI (Prompt API) is not enabled in this browser. Try WebLLM or Ollama.'
    );
  }

  // WebLLM via WebGPU
  if (!navigator.gpu) {
    throw new Error('WebGPU is not supported in this browser; WebLLM requires WebGPU.');
  }

  onProgress?.('Loading WebLLM runtime…');
  const webllm = await import(/* @vite-ignore */ 'https://esm.run/@mlc-ai/web-llm');
  const modelId = browserConfig.webllmModel || 'Llama-3.2-1B-Instruct-q4f16_1-MLC';

  if (!cachedWebLLMEngine || cachedWebLLMModel !== modelId) {
    cachedWebLLMEngine = await webllm.CreateMLCEngine(modelId, {
      initProgressCallback: (report) => {
        if (report?.text) onProgress?.(report.text);
      },
    });
    cachedWebLLMModel = modelId;
  }

  onProgress?.('Extracting requirements with WebLLM…');
  const reply = await cachedWebLLMEngine.chat.completions.create({
    messages: [
      { role: 'system', content: EXTRACTION_SYSTEM_PROMPT },
      { role: 'user', content: userPrompt },
    ],
    temperature: 0.1,
    response_format: { type: 'json_object' },
  });
  return reply.choices?.[0]?.message?.content || '';
}

async function runLocalServerAI(text, referenceToday, ollamaConfig, onProgress) {
  const base = String(ollamaConfig.baseUrl || 'http://localhost:11434').replace(/\/+$/, '');
  const model = ollamaConfig.model || 'llama3.2';
  const userPrompt = buildExtractionUserPrompt(text, referenceToday);
  const headers = { 'Content-Type': 'application/json' };
  if (ollamaConfig.apiKey) headers.Authorization = `Bearer ${ollamaConfig.apiKey}`;

  onProgress?.(`Contacting ${model} on ${base}…`);

  if (ollamaConfig.serverType === 'ollama') {
    const res = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        stream: false,
        format: 'json',
        messages: [
          { role: 'system', content: EXTRACTION_SYSTEM_PROMPT },
          { role: 'user', content: userPrompt },
        ],
      }),
    });
    if (!res.ok) {
      throw new Error(`Ollama error HTTP ${res.status}: ${await res.text().catch(() => '')}`);
    }
    const data = await res.json();
    return data.message?.content || data.response || '';
  }

  // OpenAI-compatible local server (LM Studio, llama.cpp, LocalAI)
  const v1Base = base.endsWith('/v1') ? base : `${base}/v1`;
  const res = await fetch(`${v1Base}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model,
      temperature: 0.1,
      messages: [
        { role: 'system', content: EXTRACTION_SYSTEM_PROMPT },
        { role: 'user', content: userPrompt },
      ],
    }),
  });
  if (!res.ok) {
    throw new Error(`Local server HTTP ${res.status}: ${await res.text().catch(() => '')}`);
  }
  const data = await res.json();
  return data.choices?.[0]?.message?.content || '';
}

async function runCloudAPI(text, imageDataUrl, referenceToday, cloudConfig, onProgress) {
  const vendor = cloudConfig.vendor || 'openai';
  const apiKey = (cloudConfig.apiKey || '').trim();
  if (!apiKey) {
    throw new Error(`Add your ${CLOUD_VENDOR_DEFAULTS[vendor]?.label || 'API'} key in AI Settings first.`);
  }

  const model = cloudConfig.model || CLOUD_VENDOR_DEFAULTS[vendor]?.model;
  const userPrompt = buildExtractionUserPrompt(
    text || 'Extract the deadline requirements shown in the attached image.',
    referenceToday
  );

  onProgress?.(`Calling ${CLOUD_VENDOR_DEFAULTS[vendor]?.label || vendor} (${model})…`);

  if (vendor === 'gemini') {
    const parts = [{ text: `${EXTRACTION_SYSTEM_PROMPT}\n\n${userPrompt}` }];
    if (imageDataUrl) {
      const [meta, b64] = imageDataUrl.split(',');
      const mimeType = meta?.match(/data:([^;]+)/)?.[1] || 'image/png';
      if (b64) parts.push({ inline_data: { mime_type: mimeType, data: b64 } });
    }
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: 'application/json',
        },
      }),
    });
    if (!res.ok) {
      throw new Error(`Gemini HTTP ${res.status}: ${await res.text().catch(() => '')}`);
    }
    const data = await res.json();
    return data.candidates?.[0]?.content?.parts?.[0]?.text || '';
  }

  if (vendor === 'anthropic') {
    const content = [];
    if (imageDataUrl) {
      const [meta, b64] = imageDataUrl.split(',');
      const mimeType = meta?.match(/data:([^;]+)/)?.[1] || 'image/png';
      if (b64) {
        content.push({
          type: 'image',
          source: { type: 'base64', media_type: mimeType, data: b64 },
        });
      }
    }
    content.push({ type: 'text', text: userPrompt });

    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model,
        max_tokens: 2048,
        temperature: 0.1,
        system: EXTRACTION_SYSTEM_PROMPT,
        messages: [{ role: 'user', content }],
      }),
    });
    if (!res.ok) {
      throw new Error(`Anthropic HTTP ${res.status}: ${await res.text().catch(() => '')}`);
    }
    const data = await res.json();
    return data.content?.[0]?.text || '';
  }

  // OpenAI, OpenRouter, or Custom OpenAI-compatible
  const baseUrl = String(
    cloudConfig.baseUrl || CLOUD_VENDOR_DEFAULTS[vendor]?.baseUrl || 'https://api.openai.com/v1'
  ).replace(/\/+$/, '');
  const endpoint = baseUrl.endsWith('/chat/completions')
    ? baseUrl
    : `${baseUrl}/chat/completions`;

  const userContent = imageDataUrl
    ? [
        { type: 'text', text: userPrompt },
        { type: 'image_url', image_url: { url: imageDataUrl } },
      ]
    : userPrompt;

  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey}`,
  };
  if (vendor === 'openrouter') {
    headers['HTTP-Referer'] = window.location.origin;
    headers['X-Title'] = 'RealDeadline';
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model,
      temperature: 0.1,
      messages: [
        { role: 'system', content: EXTRACTION_SYSTEM_PROMPT },
        { role: 'user', content: userContent },
      ],
    }),
  });
  if (!res.ok) {
    throw new Error(`API HTTP ${res.status}: ${await res.text().catch(() => '')}`);
  }
  const data = await res.json();
  return data.choices?.[0]?.message?.content || '';
}
