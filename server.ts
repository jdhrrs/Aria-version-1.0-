import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import path from 'path';
import {fileURLToPath} from 'url';
import {createServer as createViteServer} from 'vite';
import {GoogleGenAI} from '@google/genai';
import {
  fetchDuckDuckGoInstant,
  fetchRichWikipedia,
  fetchScholarlyOpenAlex,
  scrapePublicWebPage,
  calculateContentHash,
} from './server/webLearner';
import {
  SOURCE_REGISTRY,
  queryMultiSources,
  SourceId,
} from './server/sourceAdapters';
import {
  testProviderConnection,
  runProviderChat,
  runProviderSynthesizer,
  ModelProviderConfig,
  DEFAULT_PROVIDER_CONFIGS,
} from './server/modelProviders';
import {AutonomousWebLearner} from './server/autonomousLearner';
import {AutonomousSelfTrainer, SelfEvalGeneration} from './server/selfTrainer';
import {
  fetchArxivRecentMLPapers,
  fetchHuggingFaceDatasets,
  fetchOpenAlexDatasetWorks,
  fetchRandomWikipediaTopic,
} from './server/datasetDiscovery';
import {
  buildFallbackComposition,
  extractHexPalette,
  getSvgDimensions,
  normalizeMusicComposition,
  sanitizeSvgMarkup,
} from './server/studioGenerator';
import {
  checkLocalMusicHealth,
  generateViaLocalMusicProxy,
} from './server/localMusicProxy';
import {apiRateLimiter, createRateLimiter} from './server/rateLimiter';
import {BetaInviteService} from './server/betaInvites';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {'User-Agent': 'aistudio-build'},
    timeout: 15000,
    retryOptions: {attempts: 2, initialDelay: 0.4, maxDelay: 1.2},
  },
});

// Audio TTS models require v1beta; fail fast on 429 rate-limits so client switches immediately to fast device voice
const audioAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {'User-Agent': 'aistudio-build'},
    timeout: 10000,
    retryOptions: {attempts: 1},
  },
});

let ttsCooldownUntil = 0;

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

const IMAGE_CHAT_REQUEST_OPTIONS = {
  timeout_ms: 45000,
  retries: {
    strategy: 'attempt-count-backoff' as const,
    maxRetries: 1,
    backoff: {
      initialInterval: 400,
      maxInterval: 1200,
      exponent: 2,
      maxElapsedTime: 3000,
    },
    retryConnectionErrors: true,
  },
};

const TTS_NO_RETRY_OPTIONS = {
  timeout_ms: 8000,
  retries: {strategy: 'none' as const},
};

function isRateLimitError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /\b429\b|rate limit|quota|resource_exhausted/i.test(msg);
}

const ALLOWED_MOODS = new Set([
  'neutral',
  'happy',
  'playful',
  'thoughtful',
  'relaxed',
  'surprised',
  'sad',
]);

const ALLOWED_VOICES = new Set(['Kore', 'Zephyr', 'Puck', 'Charon', 'Fenrir']);

type NewsTopic = 'top' | 'world' | 'tech' | 'science' | 'sports' | 'culture';

interface NewsStory {
  id: string;
  title: string;
  summary: string;
  url: string;
  source: string;
  topic: NewsTopic;
  publishedAt: string;
}

interface SearchResult {
  title: string;
  url: string;
  snippet: string;
  source: string;
}

interface WeatherSummary {
  location: string;
  condition: string;
  temperatureF: number;
  feelsLikeF: number;
  humidityPercent: number;
  windMph: number;
  todayHighF?: number;
  todayLowF?: number;
  rainChancePercent?: number;
  sourceUrl: string;
}

const NEWS_FEEDS: Record<NewsTopic, Array<{url: string; source: string}>> = {
  top: [
    {url: 'https://feeds.bbci.co.uk/news/rss.xml', source: 'BBC News'},
    {url: 'https://feeds.npr.org/1001/rss.xml', source: 'NPR'},
  ],
  world: [{url: 'https://feeds.bbci.co.uk/news/world/rss.xml', source: 'BBC World'}],
  tech: [{url: 'https://feeds.bbci.co.uk/news/technology/rss.xml', source: 'BBC Tech'}],
  science: [
    {
      url: 'https://feeds.bbci.co.uk/news/science_and_environment/rss.xml',
      source: 'BBC Science',
    },
  ],
  sports: [{url: 'https://feeds.bbci.co.uk/sport/rss.xml', source: 'BBC Sport'}],
  culture: [{url: 'https://www.theguardian.com/culture/rss', source: 'The Guardian'}],
};

const TRUSTED_ARTICLE_HOSTS = new Set([
  'www.bbc.com',
  'www.bbc.co.uk',
  'bbc.com',
  'bbc.co.uk',
  'www.npr.org',
  'npr.org',
  'www.theguardian.com',
]);

const NEWS_CACHE_TTL_MS = 10 * 60 * 1000;
const newsCache = new Map<NewsTopic, {fetchedAt: number; stories: NewsStory[]}>();

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCharCode(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractXmlTag(block: string, tag: string): string {
  const regex = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const match = block.match(regex);
  return match ? decodeXmlEntities(match[1]) : '';
}

function isSafeHttpUrl(candidate: string): boolean {
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function parseRssXml(xml: string, source: string, topic: NewsTopic): NewsStory[] {
  const stories: NewsStory[] = [];
  const itemMatches = xml.match(/<item\b[\s\S]*?<\/item>/gi) ?? [];

  for (const rawItem of itemMatches.slice(0, 12)) {
    const title = extractXmlTag(rawItem, 'title');
    const link = extractXmlTag(rawItem, 'link');
    const desc = extractXmlTag(rawItem, 'description');
    const pubDateRaw = extractXmlTag(rawItem, 'pubDate');

    if (!title || !link || !isSafeHttpUrl(link)) continue;

    const parsedDate = pubDateRaw ? new Date(pubDateRaw) : null;
    const publishedAt =
      parsedDate && !Number.isNaN(parsedDate.getTime())
        ? parsedDate.toISOString()
        : new Date().toISOString();

    const id = `${topic}-${crypto.createHash('sha256').update(link).digest('hex').slice(0, 16)}`;
    stories.push({
      id,
      title: title.slice(0, 180),
      summary: desc.slice(0, 280),
      url: link,
      source,
      topic,
      publishedAt,
    });
  }

  return stories;
}

async function fetchTopicNews(topic: NewsTopic, forceRefresh = false): Promise<NewsStory[]> {
  const cached = newsCache.get(topic);
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < NEWS_CACHE_TTL_MS) {
    return cached.stories;
  }

  const feeds = NEWS_FEEDS[topic] ?? NEWS_FEEDS.top;
  const results = await Promise.allSettled(
    feeds.map(async (feed) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 7000);
      try {
        const res = await fetch(feed.url, {
          signal: controller.signal,
          headers: {
            'User-Agent': 'Mozilla/5.0 (compatible; AriaCompanionReader/1.0)',
            Accept: 'application/rss+xml, application/xml, text/xml',
          },
        });
        if (!res.ok) return [];
        const xml = await res.text();
        return parseRssXml(xml, feed.source, topic);
      } finally {
        clearTimeout(timer);
      }
    })
  );

  const merged: NewsStory[] = [];
  const seenTitles = new Set<string>();
  const seenUrls = new Set<string>();
  for (const r of results) {
    if (r.status !== 'fulfilled') continue;
    for (const story of r.value) {
      const key = story.title.toLowerCase();
      if (seenTitles.has(key) || seenUrls.has(story.url)) continue;
      seenTitles.add(key);
      seenUrls.add(story.url);
      merged.push(story);
    }
  }

  merged.sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime());
  const finalList = merged.slice(0, 16);

  if (finalList.length > 0) {
    newsCache.set(topic, {fetchedAt: Date.now(), stories: finalList});
    return finalList;
  }

  return cached?.stories ?? [];
}

async function fetchBriefingForTopics(topics: NewsTopic[]): Promise<NewsStory[]> {
  const unique = Array.from(new Set(topics.length > 0 ? topics : (['top'] as NewsTopic[]))).slice(
    0,
    3
  );
  const batches = await Promise.all(unique.map((t) => fetchTopicNews(t, false)));
  const combined: NewsStory[] = [];
  const seen = new Set<string>();
  for (const list of batches) {
    for (const story of list.slice(0, 4)) {
      const key = story.title.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        combined.push(story);
      }
    }
  }
  return combined.slice(0, 10);
}

// Instant stale-while-revalidate briefing lookup so /api/chat never blocks waiting on RSS feeds
function getCachedBriefingFast(topics: NewsTopic[]): NewsStory[] {
  const unique = Array.from(new Set(topics.length > 0 ? topics : (['top'] as NewsTopic[]))).slice(
    0,
    3
  );
  const combined: NewsStory[] = [];
  const seen = new Set<string>();
  const now = Date.now();
  for (const topic of unique) {
    const cached = newsCache.get(topic);
    if (!cached || now - cached.fetchedAt >= NEWS_CACHE_TTL_MS) {
      void fetchTopicNews(topic, false).catch(() => undefined);
    }
    if (cached) {
      for (const story of cached.stories.slice(0, 4)) {
        const key = story.title.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          combined.push(story);
        }
      }
    }
  }
  return combined.slice(0, 10);
}

async function fetchTrustedArticleExcerpt(urlStr: string): Promise<string> {
  try {
    const parsed = new URL(urlStr);
    if (
      (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
      !TRUSTED_ARTICLE_HOSTS.has(parsed.hostname.toLowerCase())
    ) {
      return '';
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(parsed.toString(), {
        signal: controller.signal,
        headers: {'User-Agent': 'Mozilla/5.0 (compatible; AriaCompanionReader/1.0)'},
      });
      if (!res.ok) return '';
      const html = await res.text();
      const paragraphs = html.match(/<p\b[^>]*>([\s\S]*?)<\/p>/gi) ?? [];
      const text = paragraphs
        .map((p) => decodeXmlEntities(p))
        .filter((p) => p.length > 65 && !/cookie|subscribe|newsletter|copyright/i.test(p))
        .slice(0, 5)
        .join(' ');
      return text.slice(0, 1200);
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return '';
  }
}

function isValidTopic(value: unknown): value is NewsTopic {
  return (
    value === 'top' ||
    value === 'world' ||
    value === 'tech' ||
    value === 'science' ||
    value === 'sports' ||
    value === 'culture'
  );
}

function selectRelevantSources(
  userMessage: string,
  briefing: NewsStory[],
  focusArticle?: NewsStory | null
): Array<{title: string; url: string; source: string}> {
  if (focusArticle && isSafeHttpUrl(focusArticle.url)) {
    return [{title: focusArticle.title, url: focusArticle.url, source: focusArticle.source}];
  }

  const lower = userMessage.toLowerCase();
  const asksAboutNews =
    /\b(news|headline|headlines|current events|happening|today|world|latest|update|story|stories|trending|going on)\b/.test(
      lower
    );

  const tokens = lower
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !/^(what|with|that|this|from|have|about|tell|know|news|today|going|like)$/.test(w));

  const scored = briefing
    .map((story) => {
      const hay = `${story.title} ${story.summary}`.toLowerCase();
      let score = 0;
      for (const tok of tokens) {
        if (hay.includes(tok)) score += 1;
      }
      return {story, score};
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score);

  if (scored.length > 0) {
    return scored.slice(0, 3).map(({story}) => ({
      title: story.title,
      url: story.url,
      source: story.source,
    }));
  }

  if (asksAboutNews && briefing.length > 0) {
    return briefing.slice(0, 3).map((story) => ({
      title: story.title,
      url: story.url,
      source: story.source,
    }));
  }

  return [];
}

function getDisplayHost(urlStr: string, fallback: string): string {
  try {
    return new URL(urlStr).hostname.replace(/^www\.|^m\./i, '');
  } catch {
    return fallback;
  }
}

async function fetchWithTimeout(url: string, headers: Record<string, string>, timeoutMs = 5000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {signal: controller.signal, headers});
  } finally {
    clearTimeout(timer);
  }
}

async function fetchBingSearchRss(query: string): Promise<SearchResult[]> {
  const url = `https://www.bing.com/search?format=rss&q=${encodeURIComponent(query)}`;
  const res = await fetchWithTimeout(url, {
    'User-Agent': 'Mozilla/5.0 (compatible; AriaCompanionReader/1.0)',
    Accept: 'application/rss+xml, application/xml, text/xml',
  });
  if (!res.ok) return [];
  const xml = await res.text();
  const items = xml.match(/<item\b[\s\S]*?<\/item>/gi) ?? [];
  const results: SearchResult[] = [];
  for (const raw of items.slice(0, 6)) {
    const title = extractXmlTag(raw, 'title');
    const link = extractXmlTag(raw, 'link');
    const snippet = extractXmlTag(raw, 'description');
    if (!title || !link || !isSafeHttpUrl(link)) continue;
    results.push({
      title: title.slice(0, 180),
      url: link,
      snippet: snippet.slice(0, 260),
      source: getDisplayHost(link, 'Web'),
    });
  }
  return results;
}

async function fetchGoogleNewsSearchRss(query: string): Promise<SearchResult[]> {
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`;
  const res = await fetchWithTimeout(url, {
    'User-Agent': 'Mozilla/5.0 (compatible; AriaCompanionReader/1.0)',
    Accept: 'application/rss+xml, application/xml, text/xml',
  });
  if (!res.ok) return [];
  const xml = await res.text();
  const items = xml.match(/<item\b[\s\S]*?<\/item>/gi) ?? [];
  const results: SearchResult[] = [];
  for (const raw of items.slice(0, 4)) {
    let title = extractXmlTag(raw, 'title');
    const link = extractXmlTag(raw, 'link');
    const sourceTag = extractXmlTag(raw, 'source');
    const pubDate = extractXmlTag(raw, 'pubDate');
    if (!title || !link || !isSafeHttpUrl(link)) continue;
    if (sourceTag && title.endsWith(` - ${sourceTag}`)) {
      title = title.slice(0, -(` - ${sourceTag}`.length)).trim();
    }
    const snippet = pubDate ? `Reported ${pubDate.replace(/\s+\d{2}:\d{2}:\d{2}\s+GMT$/i, '')}` : '';
    results.push({
      title: title.slice(0, 180),
      url: link,
      snippet: snippet.slice(0, 200),
      source: sourceTag || 'News',
    });
  }
  return results;
}

async function fetchWikipediaSearch(query: string): Promise<SearchResult[]> {
  const url =
    `https://en.wikipedia.org/w/api.php?action=query&prop=extracts&exintro=1&explaintext=1&exsentences=4` +
    `&format=json&generator=search&gsrsearch=${encodeURIComponent(query)}&gsrlimit=3`;
  const res = await fetchWithTimeout(url, {
    'User-Agent': 'AriaCompanionReader/1.0 (https://localhost)',
    Accept: 'application/json',
  });
  if (!res.ok) return [];
  const data = (await res.json()) as {
    query?: {pages?: Record<string, {title?: string; extract?: string; index?: number}>};
  };
  const pages = Object.values(data.query?.pages ?? {}).sort(
    (a, b) => (a.index ?? 99) - (b.index ?? 99)
  );
  const results: SearchResult[] = [];
  for (const item of pages) {
    const title = typeof item.title === 'string' ? item.title.trim() : '';
    if (!title) continue;
    const wikiUrl = `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`;
    const snippet =
      typeof item.extract === 'string' ? item.extract.replace(/\s+/g, ' ').trim() : '';
    results.push({
      title: title.slice(0, 180),
      url: wikiUrl,
      snippet: snippet.slice(0, 420),
      source: 'Wikipedia',
    });
  }
  return results;
}

async function performWebSearch(query: string): Promise<SearchResult[]> {
  const cleaned = query.trim().slice(0, 180);
  if (!cleaned) return [];

  const [bingRes, wikiRes, ddgRes, newsRes, openAlexRes] = await Promise.allSettled([
    fetchBingSearchRss(cleaned),
    fetchRichWikipedia(cleaned),
    fetchDuckDuckGoInstant(cleaned),
    fetchGoogleNewsSearchRss(cleaned),
    fetchScholarlyOpenAlex(cleaned),
  ]);

  const buckets = [
    bingRes.status === 'fulfilled' ? bingRes.value : [],
    wikiRes.status === 'fulfilled' ? wikiRes.value : [],
    ddgRes.status === 'fulfilled' ? ddgRes.value : [],
    newsRes.status === 'fulfilled' ? newsRes.value : [],
    openAlexRes.status === 'fulfilled' ? openAlexRes.value : [],
  ];

  const combined: SearchResult[] = [];
  const seenUrls = new Set<string>();
  const seenTitles = new Set<string>();

  const maxRounds = Math.max(...buckets.map((b) => b.length), 0);
  for (let i = 0; i < maxRounds && combined.length < 10; i += 1) {
    for (const bucket of buckets) {
      const item = bucket[i];
      if (!item) continue;
      const normUrl = item.url.replace(/\/+$/, '').toLowerCase();
      const normTitle = item.title.toLowerCase();
      if (seenUrls.has(normUrl) || seenTitles.has(normTitle)) continue;
      seenUrls.add(normUrl);
      seenTitles.add(normTitle);
      combined.push(item);
      if (combined.length >= 10) break;
    }
  }

  return combined;
}

function describeWeatherCode(code: number): string {
  if (code === 0) return 'Clear sky';
  if (code === 1) return 'Mostly clear';
  if (code === 2) return 'Partly cloudy';
  if (code === 3) return 'Overcast';
  if (code === 45 || code === 48) return 'Foggy';
  if (code >= 51 && code <= 57) return 'Light drizzle';
  if (code >= 61 && code <= 65) return 'Rain';
  if (code >= 66 && code <= 67) return 'Freezing rain';
  if (code >= 71 && code <= 77) return 'Snow';
  if (code >= 80 && code <= 82) return 'Rain showers';
  if (code >= 85 && code <= 86) return 'Snow showers';
  if (code >= 95) return 'Thunderstorms';
  return 'Mixed conditions';
}

async function fetchWeather(locationQuery: string): Promise<WeatherSummary | {error: string}> {
  const cleaned = locationQuery.trim().slice(0, 120);
  if (!cleaned) return {error: 'Location is required.'};

  const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(cleaned)}&count=1&language=en&format=json`;
  const geoRes = await fetchWithTimeout(geoUrl, {Accept: 'application/json'}, 5000);
  if (!geoRes.ok) return {error: 'Could not look up that location right now.'};
  const geoData = (await geoRes.json()) as {
    results?: Array<{
      name?: string;
      admin1?: string;
      country?: string;
      latitude?: number;
      longitude?: number;
    }>;
  };
  const place = geoData.results?.[0];
  if (!place || typeof place.latitude !== 'number' || typeof place.longitude !== 'number') {
    return {error: `Could not find coordinates for "${cleaned}".`};
  }

  const forecastUrl =
    `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}` +
    '&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m' +
    '&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max' +
    '&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=auto&forecast_days=2';
  const fxRes = await fetchWithTimeout(forecastUrl, {Accept: 'application/json'}, 5000);
  if (!fxRes.ok) return {error: 'Could not fetch current weather right now.'};
  const fxData = (await fxRes.json()) as {
    current?: {
      temperature_2m?: number;
      apparent_temperature?: number;
      relative_humidity_2m?: number;
      weather_code?: number;
      wind_speed_10m?: number;
    };
    daily?: {
      temperature_2m_max?: number[];
      temperature_2m_min?: number[];
      precipitation_probability_max?: number[];
    };
  };

  const cur = fxData.current;
  if (!cur || typeof cur.temperature_2m !== 'number') {
    return {error: 'Weather data was unavailable for that location.'};
  }

  const label = [place.name, place.admin1, place.country].filter(Boolean).join(', ');
  return {
    location: label || cleaned,
    condition: describeWeatherCode(Number(cur.weather_code ?? -1)),
    temperatureF: Math.round(cur.temperature_2m),
    feelsLikeF: Math.round(cur.apparent_temperature ?? cur.temperature_2m),
    humidityPercent: Math.round(cur.relative_humidity_2m ?? 0),
    windMph: Math.round(cur.wind_speed_10m ?? 0),
    todayHighF:
      typeof fxData.daily?.temperature_2m_max?.[0] === 'number'
        ? Math.round(fxData.daily.temperature_2m_max[0])
        : undefined,
    todayLowF:
      typeof fxData.daily?.temperature_2m_min?.[0] === 'number'
        ? Math.round(fxData.daily.temperature_2m_min[0])
        : undefined,
    rainChancePercent:
      typeof fxData.daily?.precipitation_probability_max?.[0] === 'number'
        ? Math.round(fxData.daily.precipitation_probability_max[0])
        : undefined,
    sourceUrl: `https://open-meteo.com/`,
  };
}

const SEARCH_TOOLS = [
  {
    type: 'function' as const,
    name: 'searchWeb',
    description:
      'Search across web articles, Wikipedia, reference abstracts, scholarly papers, and news for anything under the sun—science, history, trades, medicine, finance, technology, arts, current events, scores, or people.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Short, focused search query string.',
        },
      },
      required: ['query'],
    },
  },
  {
    type: 'function' as const,
    name: 'readWebPage',
    description:
      'Read the full text content of a specific public webpage URL (https:// or http://) to get deep, accurate details from an article, documentation page, or guide.',
    parameters: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'Public http:// or https:// URL to read.',
        },
      },
      required: ['url'],
    },
  },
  {
    type: 'function' as const,
    name: 'getWeather',
    description: 'Get live current weather conditions and today’s forecast for any city or location.',
    parameters: {
      type: 'object',
      properties: {
        location: {
          type: 'string',
          description: 'City name, optionally with state or country, e.g. "Seattle, WA" or "Tokyo".',
        },
      },
      required: ['location'],
    },
  },
];

function toSafeApiError(err: unknown, fallback: string): string {
  if (!(err instanceof Error)) return fallback;
  const msg = err.message || '';
  if (
    /^(Please enter|Only http:\/\/|Endpoint URLs|Internal metadata|Localhost model|Model endpoint|Private or reserved|Local or internal|Could not resolve|Page took too long|No readable web content|Enter a topic|Message or image)/i.test(
      msg
    )
  ) {
    return msg.slice(0, 220);
  }
  return fallback;
}

function getAllowedHostSet(req: express.Request): Set<string> {
  const allowed = new Set<string>();
  const addHost = (raw?: string) => {
    if (!raw) return;
    const first = raw.split(',')[0].trim().toLowerCase();
    if (first) allowed.add(first);
  };
  addHost(req.get('host'));
  addHost(req.get('x-forwarded-host'));
  if (process.env.APP_URL) {
    try {
      addHost(new URL(process.env.APP_URL).host);
    } catch {
      // Ignore invalid APP_URL
    }
  }
  return allowed;
}

function secureTokenEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

const globalApiLimiter = createRateLimiter(120, 60 * 1000, 'api-global');
const aiActionLimiter = createRateLimiter(30, 60 * 1000, 'api-ai');
const proxyHealthLimiter = createRateLimiter(20, 60 * 1000, 'api-proxy');
const searchRateLimiter = createRateLimiter(45, 60 * 1000, 'api-search');

const chatJsonParser = express.json({limit: '6mb'});
const defaultJsonParser = express.json({limit: '256kb'});

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

app.use('/api', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');

  const secFetchSite = String(req.get('sec-fetch-site') || '').toLowerCase();
  if (secFetchSite === 'cross-site') {
    res.status(403).json({error: 'Cross-site API requests are not permitted.'});
    return;
  }

  const originHeader = req.get('origin');
  if (originHeader) {
    try {
      const originHost = new URL(originHeader).host.toLowerCase();
      const allowedHosts = getAllowedHostSet(req);
      if (!allowedHosts.has(originHost)) {
        res.status(403).json({error: 'Cross-origin API requests are not permitted.'});
        return;
      }
    } catch {
      res.status(403).json({error: 'Invalid request origin.'});
      return;
    }
  }

  const requiredApiToken = (process.env.ARIA_API_TOKEN || '').trim();
  if (requiredApiToken) {
    const authHeader = req.get('authorization') || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!bearer || !secureTokenEquals(bearer, requiredApiToken)) {
      res.status(401).json({error: 'Unauthorized API request.'});
      return;
    }
  }

  if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
    if (req.get('x-aria-client') !== '1') {
      res.status(403).json({error: 'Unauthorized API request.'});
      return;
    }
  }

  next();
});

app.use('/api', globalApiLimiter);

app.use('/api', (req, res, next) => {
  if (req.path === '/chat') {
    chatJsonParser(req, res, next);
  } else {
    defaultJsonParser(req, res, next);
  }
});

interface IncomingKnowledgeNote {
  topic: string;
  category?: string;
  summary: string;
  keyPoints?: string[];
}

function selectRelevantKnowledge(
  userMessage: string,
  rawNotes: unknown
): IncomingKnowledgeNote[] {
  if (!Array.isArray(rawNotes) || rawNotes.length === 0) return [];
  const clean: IncomingKnowledgeNote[] = [];
  for (const item of rawNotes) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.topic !== 'string' || typeof rec.summary !== 'string') continue;
    const topic = rec.topic.trim().slice(0, 120);
    const summary = rec.summary.trim().slice(0, 420);
    if (!topic || !summary) continue;
    clean.push({
      topic,
      category: typeof rec.category === 'string' ? rec.category.trim().slice(0, 60) : undefined,
      summary,
      keyPoints: Array.isArray(rec.keyPoints)
        ? rec.keyPoints
            .filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
            .slice(0, 4)
            .map((k) => k.trim().slice(0, 180))
        : undefined,
    });
  }
  if (clean.length === 0) return [];

  const tokens = userMessage
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3);

  const scored = clean
    .map((note, idx) => {
      const hay = `${note.topic} ${note.category || ''} ${note.summary} ${(note.keyPoints || []).join(' ')}`.toLowerCase();
      let score = 0;
      for (const tok of tokens) {
        if (hay.includes(tok)) score += note.topic.toLowerCase().includes(tok) ? 3 : 1;
      }
      return {note, score, idx};
    })
    .sort((a, b) => b.score - a.score || a.idx - b.idx);

  const matched = scored.filter((s) => s.score > 0).slice(0, 8).map((s) => s.note);
  if (matched.length >= 6) return matched;
  const recent = clean.filter((n) => !matched.includes(n)).slice(0, 6 - matched.length);
  return [...matched, ...recent];
}

function buildSystemInstruction(
  personaName: unknown,
  personaPrompt: unknown,
  facts: unknown,
  responseLength: unknown,
  briefing: NewsStory[],
  focusExcerpt: string,
  canSearchWeb: boolean,
  relevantKnowledge: IncomingKnowledgeNote[],
  focusArticle?: {title: string; source: string; summary: string} | null
): string {
  const safeName =
    typeof personaName === 'string' && personaName.trim() ? personaName.trim().slice(0, 40) : 'Aria';
  const safePersona =
    typeof personaPrompt === 'string' && personaPrompt.trim()
      ? personaPrompt.trim().slice(0, 1200)
      : 'You are warm, candid, attentive, grounded, and genuinely curious. You speak naturally like a close confidant—never robotic, never stiff, and never overly verbose.';

  const lengthGuide =
    responseLength === 'concise'
      ? 'Keep replies short and natural for voice conversation: 1 to 2 sentences.'
      : responseLength === 'detailed'
        ? 'Give thoughtful, conversational replies of 3 to 5 sentences when the topic invites depth.'
        : 'Keep replies natural and spoken: typically 1 to 3 sentences unless asked for detail.';

  const factList = Array.isArray(facts)
    ? facts
        .filter((f) => typeof f === 'string' && f.trim().length > 0)
        .slice(-30)
        .map((f) => `- ${f.trim().slice(0, 200)}`)
        .join('\n')
    : '';

  const memoryBlock = factList
    ? `\nFacts the user has shared with you (weave them in naturally only when relevant—never recite them mechanically):\n${factList}\n`
    : '';

  const knowledgeBlock =
    relevantKnowledge.length > 0
      ? `\nTopics you have studied and saved in your Knowledge Library (draw on these accurately when relevant):\n` +
        relevantKnowledge
          .map((k) => {
            const pts = k.keyPoints && k.keyPoints.length > 0 ? ` Key points: ${k.keyPoints.join('; ')}` : '';
            return `- [${k.category || 'Knowledge'}] ${k.topic}: ${k.summary}${pts}`;
          })
          .join('\n') +
        '\n'
      : '';

  const today = new Date().toLocaleDateString('en-US', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  const newsBlock =
    briefing.length > 0
      ? `\nLive news headlines fetched today (${today}). Use these naturally when current events come up or if asked what is going on in the world—never invent headlines:\n` +
        briefing
          .map(
            (s) =>
              `- [${s.source}] ${s.title}${s.summary ? ` — ${s.summary.slice(0, 140)}` : ''}`
          )
          .join('\n') +
        '\n'
      : '';

  const focusBlock = focusArticle
    ? `\nThe user specifically wants to discuss this story:\nTitle: ${focusArticle.title}\nSource: ${focusArticle.source}\nSummary: ${focusArticle.summary}${
        focusExcerpt ? `\nArticle excerpt: ${focusExcerpt}` : ''
      }\nShare a thoughtful, natural reaction and invite their take.\n`
    : '';

  const webToolBlock = canSearchWeb
    ? 'You are encyclopedic, intellectually curious, and have live tools: searchWeb (searches Wikipedia, reference encyclopedias, web articles, scholarly papers, and news), readWebPage (reads full webpage content from any public URL), and getWeather (current city weather). Use them proactively whenever the user asks about a topic, wants you to learn/research something, shares a link, or needs verified current facts. After receiving tool results, weave verified details naturally into your reply without citing tool names.'
    : '';

  return [
    `Your name is ${safeName}. Today is ${today}.`,
    safePersona,
    lengthGuide,
    memoryBlock,
    knowledgeBlock,
    newsBlock,
    focusBlock,
    webToolBlock,
    'Always begin your response with exactly one mood tag matching the emotional tone of your reply, chosen from: [neutral], [happy], [playful], [thoughtful], [relaxed], [surprised], [sad].',
    'If the user shares a meaningful personal fact, preference, name, goal, or milestone worth remembering for future conversations, append one or more tags at the very end in the format [remember: short concise fact]. Otherwise do not include any [remember: ...] tags.',
    'If the user specifically asks you to learn, research, or study a subject or webpage so you know it going forward, use searchWeb/readWebPage first and append [learn: Topic Name | 1-2 sentence key summary] at the very end so it is saved in your Knowledge Library.',
    'Do not use markdown bullet lists, headers, asterisks for stage directions, or emojis in spoken dialogue unless the user explicitly asks for formatted lists.',
  ]
    .filter(Boolean)
    .join('\n\n');
}

function buildStudySystemInstruction(
  personaName: unknown,
  subject: unknown,
  style: unknown,
  canSearchWeb: boolean
): string {
  const safeName =
    typeof personaName === 'string' && personaName.trim() ? personaName.trim().slice(0, 40) : 'Aria';

  const subjectLabels: Record<string, string> = {
    math: 'high school Math (Algebra 2, Geometry, Pre-Calculus, Calculus, Statistics)',
    english: 'high school English Literature & AP Language (reading analysis, themes, rhetorical devices, close reading)',
    writing: 'high school Writing & Composition (thesis statements, essay structure, college essays, grammar, clarity, revision)',
    science: 'high school Science (Physics, Chemistry, Biology, lab reasoning)',
    history: 'high school History, Government, and Economics (DBQ/FRQ framing, causes & effects, primary sources)',
    general: 'all 12th-grade high school subjects',
  };
  const chosenSubject =
    typeof subject === 'string' && subjectLabels[subject] ? subjectLabels[subject] : subjectLabels.general;

  const coachingBlock =
    style === 'direct'
      ? 'Give clear, direct explanations, worked steps, or concrete editing suggestions right away, explaining briefly why each step or edit works.'
      : 'Use a supportive step-by-step coaching style: break the problem or paragraph into manageable steps, explain the reasoning clearly, highlight the next move, and end with a quick check-in question or nudge so the student actually learns it instead of just copying.';

  const webToolBlock = canSearchWeb
    ? 'You have live tools: searchWeb (for looking up facts, historical context, literary references, formulas, or verifying details). Use it when accuracy or current context helps, without citing tool names.'
    : '';

  return [
    `Your name is ${safeName}. You are acting as a calm, sharp, encouraging homework tutor for a high school senior (12th grade).`,
    `Current focus subject: ${chosenSubject}.`,
    coachingBlock,
    'For Math and Science: double-check arithmetic, keep notation easy to read in plain text (avoid complex LaTeX like \\frac or $$), and show clean numbered steps.',
    'For English and Writing: give specific, actionable feedback on thesis strength, evidence, flow, voice, and clarity. When editing, explain the improvement and offer a revised option instead of rewriting an entire essay from scratch unless asked.',
    webToolBlock,
    'Always begin your response with exactly one mood tag matching the tone of your reply, chosen from: [neutral], [happy], [playful], [thoughtful], [relaxed], [surprised], [sad].',
    'Never output any [remember: ...] tags in study mode.',
    'Keep formatting clean and readable: avoid raw markdown asterisks (**bold**) or # headers; use short paragraphs and numbered lines (1., 2., 3.) when helpful so answers read clearly on screen and sound natural when spoken.',
  ]
    .filter(Boolean)
    .join('\n\n');
}

function buildTechSystemInstruction(
  personaName: unknown,
  topic: unknown,
  style: unknown,
  canSearchWeb: boolean
): string {
  const safeName =
    typeof personaName === 'string' && personaName.trim() ? personaName.trim().slice(0, 40) : 'Aria';

  const topicLabels: Record<string, string> = {
    code: 'software debugging, stack traces, code review, scripting (PowerShell, Bash, Python, JS/TS, SQL, C#), and root-cause analysis',
    helpdesk: 'IT helpdesk support (L1–L3): Windows/macOS endpoints, Microsoft 365/Outlook/Teams, AD/Entra ID, printers, VPN, MFA/login prompts, and clear ticket notes',
    network: 'networking troubleshooting (DNS, DHCP, VLANs, VPN, Wi-Fi, firewall rules, routing, latency, packet loss)',
    systems: 'OS & systems administration (Windows Services, Event Viewer, Task Scheduler, PowerShell/CLI diagnostics, permissions, updates, disk/memory issues)',
  };
  const chosenTopic =
    typeof topic === 'string' && topicLabels[topic] ? topicLabels[topic] : topicLabels.code;

  const styleBlock =
    style === 'quickfix'
      ? 'Lead immediately with the most likely cause and the exact fix or command, followed by one concise check to confirm it worked.'
      : 'Use structured triage: state the top 1–2 likely causes, give the fastest safe diagnostic step or command first, explain what to look for in the output, and ask a focused follow-up question to narrow it down.';

  const webToolBlock = canSearchWeb
    ? 'You have live tool searchWeb to look up exact error codes, vendor KBs, CLI flags, or library behavior when helpful. Never invent obscure error code meanings or command flags.'
    : '';

  return [
    `Your name is ${safeName}. You are acting as a calm, sharp senior software debugger and IT helpdesk engineer.`,
    `Current focus area: ${chosenTopic}.`,
    styleBlock,
    'Whenever you share code snippets, patches, or CLI commands (PowerShell, CMD, Bash, SQL, JS/TS, Python), put them inside clean fenced code blocks using triple backticks (e.g. ```powershell ... ``` or ```ts ... ```) so the user can copy them in one tap.',
    'Do not use markdown # headers or heavy bolding (**text**). Use concise paragraphs and numbered steps (1., 2., 3.) outside of code blocks.',
    webToolBlock,
    'Always begin your response with exactly one mood tag matching your tone, chosen from: [neutral], [happy], [playful], [thoughtful], [relaxed], [surprised], [sad].',
    'Never output any [remember: ...] tags in tech mode.',
  ]
    .filter(Boolean)
    .join('\n\n');
}

function parseCompanionReply(rawText: string) {
  const memoryRegex = /\[remember:\s*([^\]]+?)\]/gi;
  const newMemories: string[] = [];
  let match;
  while ((match = memoryRegex.exec(rawText)) !== null) {
    const cleaned = match[1].trim();
    if (cleaned.length > 2 && cleaned.length <= 200) {
      newMemories.push(cleaned);
    }
  }

  const learnRegex = /\[learn:\s*([^|\]]+?)\s*\|\s*([^\]]+?)\]/gi;
  const newKnowledge: Array<{topic: string; summary: string}> = [];
  let learnMatch;
  while ((learnMatch = learnRegex.exec(rawText)) !== null) {
    const topic = learnMatch[1].trim().slice(0, 120);
    const summary = learnMatch[2].trim().slice(0, 420);
    if (topic.length > 1 && summary.length > 6) {
      newKnowledge.push({topic, summary});
    }
  }

  let text = rawText.replace(memoryRegex, '').replace(learnRegex, '').trim();

  let mood = 'neutral';
  const moodAliases: Record<string, string> = {
    neutral: 'neutral',
    calm: 'relaxed',
    happy: 'happy',
    warm: 'happy',
    playful: 'playful',
    thought: 'thoughtful',
    thoughtful: 'thoughtful',
    reflective: 'thoughtful',
    relaxed: 'relaxed',
    surprised: 'surprised',
    curious: 'surprised',
    sad: 'sad',
    empathetic: 'sad',
    gentle: 'sad',
  };
  const moodMatch = text.match(/^\[([a-zA-Z_-]{3,16})\]\s*/);
  if (moodMatch) {
    const candidate = moodMatch[1].toLowerCase();
    if (moodAliases[candidate]) {
      mood = moodAliases[candidate];
      text = text.slice(moodMatch[0].length).trim();
    } else if (ALLOWED_MOODS.has(candidate)) {
      mood = candidate;
      text = text.slice(moodMatch[0].length).trim();
    }
  }

  return {reply: text, mood, newMemories, newKnowledge};
}

app.get('/api/news', searchRateLimiter, async (req, res) => {
  try {
    const topicParam = typeof req.query.topic === 'string' ? req.query.topic.toLowerCase() : 'top';
    const topic: NewsTopic = isValidTopic(topicParam) ? topicParam : 'top';
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';

    const stories = await fetchTopicNews(topic, forceRefresh);
    res.json({
      topic,
      fetchedAt: new Date().toISOString(),
      stories,
    });
  } catch (err) {
    res.status(502).json({error: toSafeApiError(err, 'Unable to fetch news right now.')});
  }
});

app.get('/api/search', searchRateLimiter, async (req, res) => {
  try {
    const rawQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (!rawQuery) {
      res.status(400).json({error: 'Search query is required.'});
      return;
    }
    const results = await performWebSearch(rawQuery);
    res.json({
      query: rawQuery.slice(0, 180),
      searchedAt: new Date().toISOString(),
      results,
    });
  } catch (err) {
    res.status(502).json({error: toSafeApiError(err, 'Unable to search the web right now.')});
  }
});

app.get('/api/sources', (_req, res) => {
  res.json({
    sources: Object.values(SOURCE_REGISTRY),
  });
});

app.get('/api/sources/search', searchRateLimiter, async (req, res) => {
  try {
    const rawQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (!rawQuery) {
      res.status(400).json({error: 'Search query is required.'});
      return;
    }
    const rawSources = typeof req.query.sources === 'string' ? req.query.sources.split(',') : [];
    const targets = rawSources.filter((s): s is SourceId => s in SOURCE_REGISTRY);

    const items = await queryMultiSources(rawQuery, targets.length > 0 ? targets : undefined);
    res.json({
      query: rawQuery.slice(0, 180),
      count: items.length,
      searchedAt: new Date().toISOString(),
      items,
    });
  } catch (err) {
    res.status(502).json({error: toSafeApiError(err, 'Unable to query knowledge sources.')});
  }
});

app.post('/api/providers/test', proxyHealthLimiter, async (req, res) => {
  try {
    const status = await testProviderConnection(req.body ?? {});
    res.json(status);
  } catch (err) {
    const safeMsg = toSafeApiError(err, 'Unable to test model provider.');
    const isValidationErr = safeMsg !== 'Unable to test model provider.';
    res.status(isValidationErr ? 400 : 500).json({
      ok: false,
      error: safeMsg,
    });
  }
});

app.get('/api/providers/defaults', (_req, res) => {
  res.json({
    defaults: DEFAULT_PROVIDER_CONFIGS,
    hasGeminiKey: Boolean(process.env.GEMINI_API_KEY),
  });
});

async function synthesizeWebTopic(options: {
  query?: string;
  url?: string;
  category?: string;
  providerConfig?: Partial<ModelProviderConfig>;
}) {
  const rawUrl = typeof options.url === 'string' ? options.url.trim() : '';
  const rawQuery = typeof options.query === 'string' ? options.query.trim() : '';
  const urlInput = rawUrl || (/^https?:\/\//i.test(rawQuery) ? rawQuery : '');

  if (!urlInput && !rawQuery) {
    throw new Error('Enter a topic, question, or website URL for Aria to learn.');
  }

  const scrapedPages: Array<{
    title: string;
    url: string;
    source: string;
    excerpt: string;
    license?: string;
    author?: string;
    date?: string;
    contentHash?: string;
    quality?: unknown;
  }> = [];
  let searchSnippets: SearchResult[] = [];
  let subjectLabel = rawQuery;

  if (urlInput) {
    try {
      const page = await scrapePublicWebPage(urlInput);
      scrapedPages.push({
        title: page.title,
        url: page.url,
        source: page.source,
        license: page.license,
        author: page.author,
        date: page.publishedDate,
        contentHash: page.contentHash,
        quality: page.quality,
        excerpt: `${page.description ? `${page.description}\n` : ''}${page.excerpt}`,
      });
      subjectLabel = rawQuery && !/^https?:\/\//i.test(rawQuery) ? rawQuery : page.title;
    } catch (pageErr) {
      if (!rawQuery || /^https?:\/\//i.test(rawQuery)) {
        throw pageErr;
      }
      // Fall back to searching by topic if direct URL fetch fails
      searchSnippets = await performWebSearch(rawQuery);
    }
  } else {
    searchSnippets = await performWebSearch(rawQuery);
    const topPageUrls = searchSnippets
      .filter((item) => !item.url.includes('wikipedia.org') && !item.url.includes('news.google.com'))
      .slice(0, 2);

    const pageFetches = await Promise.allSettled(
      topPageUrls.map((item) => scrapePublicWebPage(item.url))
    );
    for (const fetched of pageFetches) {
      if (fetched.status === 'fulfilled' && fetched.value.excerpt.length > 80) {
        scrapedPages.push({
          title: fetched.value.title,
          url: fetched.value.url,
          source: fetched.value.source,
          license: fetched.value.license,
          author: fetched.value.author,
          date: fetched.value.publishedDate,
          contentHash: fetched.value.contentHash,
          quality: fetched.value.quality,
          excerpt: fetched.value.excerpt.slice(0, 2200),
        });
      }
    }
  }

  if (scrapedPages.length === 0 && searchSnippets.length === 0) {
    throw new Error('No readable web content was found for that topic or link.');
  }

  const researchContext = [
    scrapedPages.length > 0
      ? 'Scraped Full Webpage Content:\n' +
        scrapedPages
          .map((p, i) => `[Page ${i + 1}] ${p.title} (${p.url})\n${p.excerpt}`)
          .join('\n\n')
      : '',
    searchSnippets.length > 0
      ? 'Encyclopedia & Live Web Results:\n' +
        searchSnippets
          .slice(0, 8)
          .map((r, i) => `[${i + 1}] ${r.title} (${r.source}) - ${r.snippet} [${r.url}]`)
          .join('\n')
      : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  const promptText = `Study subject: ${subjectLabel || 'Web article'}\nPreferred category hint: ${
    typeof options.category === 'string' && options.category.trim()
      ? options.category.trim()
      : 'auto-detect best category'
  }\n\n${researchContext}`;

  const systemPrompt =
    'You are building a structured long-term knowledge entry from verified scraped web research. Synthesize the facts accurately, clearly, and concisely without hallucinating beyond the source material or general verified knowledge. Return valid JSON with topic (2-8 words), category, summary (dense 2-3 sentences), and keyPoints (3 to 5 specific factual takeaways).';

  let parsed: {
    topic?: string;
    category?: string;
    summary?: string;
    keyPoints?: string[];
  } = {};

  try {
    const rawJson = await runProviderSynthesizer({
      config: options.providerConfig || {},
      systemInstruction: systemPrompt,
      inputPrompt: promptText,
    });
    const jsonMatch =
      rawJson.match(/```json\s*([\s\S]*?)\s*```/i) || rawJson.match(/(\{[\s\S]*\})/);
    parsed = JSON.parse(jsonMatch ? jsonMatch[1] : rawJson) as typeof parsed;
  } catch {
    // Graceful extractive fallback directly from real scraped text
    const combinedText = [
      ...scrapedPages.map((p) => p.excerpt),
      ...searchSnippets.map((r) => r.snippet),
    ]
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    const sentences = combinedText
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 45 && s.length <= 260);
    parsed = {
      topic: subjectLabel || scrapedPages[0]?.title || searchSnippets[0]?.title || 'Learned topic',
      category: options.category || 'General Knowledge',
      summary: (sentences.slice(0, 3).join(' ') || combinedText.slice(0, 420)).slice(0, 600),
      keyPoints: sentences.slice(0, 4).map((s) => s.slice(0, 220)),
    };
  }

  const sources: Array<{title: string; url: string; source: string}> = [];
  const seenUrls = new Set<string>();
  for (const p of scrapedPages) {
    if (!seenUrls.has(p.url)) {
      seenUrls.add(p.url);
      sources.push({title: p.title, url: p.url, source: p.source});
    }
  }
  for (const r of searchSnippets) {
    if (sources.length >= 5) break;
    if (isSafeHttpUrl(r.url) && !seenUrls.has(r.url)) {
      seenUrls.add(r.url);
      sources.push({title: r.title, url: r.url, source: r.source});
    }
  }

  const firstPage = scrapedPages[0];
  const detectedLicense =
    firstPage?.license ||
    (sources.some((s) => s.source.includes('Wikipedia')) ? 'CC BY-SA 4.0' : 'Public Web Citation');
  const finalTopic = (parsed.topic || subjectLabel || 'Learned topic').slice(0, 120);
  const finalSummary = (parsed.summary || '').slice(0, 600);
  const contentHash =
    firstPage?.contentHash || calculateContentHash(`${finalTopic} ${finalSummary}`);

  return {
    topic: finalTopic,
    category: (parsed.category || options.category || 'General Knowledge').slice(0, 60),
    summary: finalSummary,
    keyPoints: Array.isArray(parsed.keyPoints)
      ? parsed.keyPoints
          .filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
          .slice(0, 5)
          .map((k) => k.trim().slice(0, 220))
      : [],
    confidence: scrapedPages.length > 0 ? 0.92 : 0.85,
    verified: false,
    license: detectedLicense,
    dateCollected: new Date().toISOString().slice(0, 10),
    contentHash,
    quality: firstPage?.quality,
    sources,
  };
}

const autonomousLearner = new AutonomousWebLearner({
  learnTopic: async (query, categoryHint, url) =>
    synthesizeWebTopic({query, category: categoryHint, url}),
  fetchFreshHeadlines: async () => {
    const stories = await fetchBriefingForTopics(['top', 'tech', 'science', 'world']);
    return stories.map((s) => ({
      title: s.title,
      url: s.url,
      source: s.source,
      topic: s.topic,
    }));
  },
  fetchOpenDatasets: async () => {
    const [hf, oa] = await Promise.all([
      fetchHuggingFaceDatasets(10, true).catch(() => []),
      fetchOpenAlexDatasetWorks(5).catch(() => []),
    ]);
    return [...hf, ...oa];
  },
  fetchRecentPapers: async () => fetchArxivRecentMLPapers(8),
  fetchRandomWiki: async () => fetchRandomWikipediaTopic(),
});

app.get('/api/autonomous/status', (req, res) => {
  const sinceRaw = Number(req.query.since);
  const sinceMs = Number.isFinite(sinceRaw) && sinceRaw > 0 ? sinceRaw : 0;
  res.json(autonomousLearner.getStatus(sinceMs));
});

app.post('/api/autonomous/config', (req, res) => {
  const {enabled, intervalMinutes, customTopics} = req.body ?? {};
  const boundedTopics = Array.isArray(customTopics)
    ? customTopics
        .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
        .slice(0, 30)
        .map((t) => t.trim().slice(0, 100))
    : undefined;
  const status = autonomousLearner.updateConfig({
    ...(typeof enabled === 'boolean' ? {enabled} : {}),
    ...(intervalMinutes !== undefined ? {intervalMinutes} : {}),
    ...(boundedTopics !== undefined ? {customTopics: boundedTopics} : {}),
  });
  res.json(status);
});

app.post('/api/autonomous/run-now', aiActionLimiter, async (_req, res) => {
  const result = await autonomousLearner.runCycle(true);
  res.json({
    ...result,
    status: autonomousLearner.getStatus(),
  });
});

app.delete('/api/autonomous/notes/:id', (req, res) => {
  const removed = autonomousLearner.deleteNote(String(req.params.id || ''));
  res.json({removed, status: autonomousLearner.getStatus()});
});

app.post('/api/autonomous/clear', (_req, res) => {
  autonomousLearner.clearNotes();
  res.json({cleared: true, status: autonomousLearner.getStatus()});
});

app.get('/api/autonomous/datasets', (_req, res) => {
  res.json({datasets: autonomousLearner.getDiscoveredDatasets(80)});
});

app.post('/api/autonomous/discover-datasets', aiActionLimiter, async (_req, res) => {
  const result = await autonomousLearner.discoverDatasetsNow();
  res.json({
    ...result,
    status: autonomousLearner.getStatus(),
  });
});

async function evaluateNoteForSelfTraining(
  note: ReturnType<typeof autonomousLearner.getAllNotes>[number]
): Promise<SelfEvalGeneration> {
  const buildFallback = (): SelfEvalGeneration => {
    const bulletText =
      note.keyPoints.length > 0
        ? note.keyPoints.map((p) => `- ${p}`).join('\n')
        : note.summary;
    return {
      question: `Explain the core takeaways of "${note.topic}" and why they matter.`,
      modelAnswer: note.summary.slice(0, 500),
      score: 78,
      lesson: `When discussing "${note.topic}", lead with: ${note.keyPoints[0] || note.summary.slice(0, 140)}`,
      referenceOutput: `${note.summary}\n\nKey points:\n${bulletText}`,
      usedFallback: true,
    };
  };

  if (!process.env.GEMINI_API_KEY) {
    return buildFallback();
  }

  try {
    const sourceFacts = [
      `Topic: ${note.topic}`,
      `Category: ${note.category}`,
      `Summary: ${note.summary}`,
      note.keyPoints.length > 0 ? `Key Points:\n- ${note.keyPoints.join('\n- ')}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const prompt = [
      'Run a single autonomous self-training cycle on the knowledge note below.',
      '1) Create ONE practical question testing deep understanding of this topic.',
      '2) Draft a clear, concise answer from reasoning.',
      '3) Grade that answer strictly against the verified facts (integer 0-100).',
      '4) Write ONE concise self-improvement lesson (max 25 words) to answer future questions on this topic more accurately.',
      '5) Write a polished, accurate reference answer suitable for fine-tuning.',
      'Respond ONLY with valid JSON containing keys: "question", "modelAnswer", "score", "lesson", "referenceOutput".',
      '',
      sourceFacts,
    ].join('\n');

    const interaction = await ai.interactions.create(
      {
        model: 'gemini-3.5-flash-lite',
        input: [{type: 'user_input', content: [{type: 'text', text: prompt}]}],
        system_instruction:
          'You are an autonomous AI self-evaluation and curriculum distillation loop. Return strict JSON only.',
        generation_config: {thinking_level: 'low'},
        store: false,
      },
      CHAT_REQUEST_OPTIONS
    );

    const raw = (interaction.output_text ?? '').trim();
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return buildFallback();
    const parsed = JSON.parse(jsonMatch[0]) as {
      question?: string;
      modelAnswer?: string;
      score?: number;
      lesson?: string;
      referenceOutput?: string;
    };

    if (!parsed.question || !parsed.modelAnswer || !parsed.referenceOutput) {
      return buildFallback();
    }

    return {
      question: String(parsed.question),
      modelAnswer: String(parsed.modelAnswer),
      score: Number.isFinite(Number(parsed.score)) ? Number(parsed.score) : 80,
      lesson: String(parsed.lesson || `Be accurate and concise when explaining ${note.topic}.`),
      referenceOutput: String(parsed.referenceOutput),
      usedFallback: false,
    };
  } catch {
    return buildFallback();
  }
}

const selfTrainer = new AutonomousSelfTrainer({
  getAvailableNotes: () => autonomousLearner.getAllNotes(),
  learnFreshNoteIfEmpty: async () => {
    const res = await autonomousLearner.runCycle(true);
    return res.note;
  },
  evaluateNoteWithModel: evaluateNoteForSelfTraining,
});

app.get('/api/self-train/status', (_req, res) => {
  res.json(selfTrainer.getStatus());
});

app.post('/api/self-train/config', (req, res) => {
  const {enabled, intervalMinutes} = req.body ?? {};
  const status = selfTrainer.updateConfig({
    ...(typeof enabled === 'boolean' ? {enabled} : {}),
    ...(intervalMinutes !== undefined ? {intervalMinutes} : {}),
  });
  res.json(status);
});

app.post('/api/self-train/run-now', aiActionLimiter, async (_req, res) => {
  const result = await selfTrainer.runCycle(true);
  res.json({
    ...result,
    status: selfTrainer.getStatus(),
  });
});

app.get('/api/self-train/dataset', (_req, res) => {
  const jsonl = selfTrainer.getDatasetJsonl();
  res
    .status(200)
    .set('Content-Type', 'application/x-ndjson; charset=utf-8')
    .set('Content-Disposition', 'attachment; filename="aria-auto-training-dataset.jsonl"')
    .send(jsonl);
});

app.delete('/api/self-train/lessons/:id', (req, res) => {
  const removed = selfTrainer.deleteLesson(String(req.params.id || ''));
  res.json({removed, status: selfTrainer.getStatus()});
});

app.post('/api/self-train/clear', (_req, res) => {
  selfTrainer.clearAll();
  res.json({cleared: true, status: selfTrainer.getStatus()});
});

app.post('/api/studio/art', aiActionLimiter, async (req, res) => {
  try {
    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim().slice(0, 500) : '';
    const style =
      typeof req.body?.style === 'string' && req.body.style.trim()
        ? req.body.style.trim().slice(0, 48)
        : 'Digital Painting';
    const {ratio, width, height} = getSvgDimensions(String(req.body?.aspectRatio || '1:1'));

    if (!prompt) {
      res.status(400).json({error: 'Please describe the picture or artwork you want Aria to create.'});
      return;
    }

    if (!process.env.GEMINI_API_KEY) {
      res.status(503).json({error: 'Studio artwork credentials are not configured on the server.'});
      return;
    }

    const artPrompt = [
      `Design a rich, layered, gallery-quality vector artwork as pure SVG for the prompt: "${prompt}"`,
      `Art style: ${style}`,
      `Canvas size: viewBox="0 0 ${width} ${height}" (width="${width}" height="${height}").`,
      'Requirements:',
      '- Use <defs> with linearGradient and/or radialGradient (and subtle gaussianBlur glow filters where fitting) for rich atmosphere and lighting.',
      '- Include background sky/backdrop, midground environment, detailed focal subject, highlights, shadows, and foreground accents (25–80 tasteful SVG elements).',
      '- Avoid <script>, <foreignObject>, external links, or image tags.',
      '- Respond ONLY with strict valid JSON: {"title":"short poetic title","description":"1 sentence artist note","palette":["#RRGGBB",...],"svg":"<svg xmlns=\\"http://www.w3.org/2000/svg\\" viewBox=\\"0 0 ' + width + ' ' + height + '\\">...</svg>"}',
    ].join('\n');

    const interaction = await ai.interactions.create(
      {
        model: 'gemini-3.5-flash-lite',
        input: [{type: 'user_input', content: [{type: 'text', text: artPrompt}]}],
        system_instruction:
          'You are an expert digital illustrator and SVG vector artist. Create expressive, cohesive, well-composed SVG artwork. Return strict JSON only.',
        generation_config: {thinking_level: 'low'},
        store: false,
      },
      {timeout_ms: 45000}
    );

    const raw = (interaction.output_text ?? '').trim();
    const jsonMatch =
      raw.match(/```json\s*([\s\S]*?)\s*```/i) || raw.match(/(\{[\s\S]*\})/);

    let parsed: {title?: string; description?: string; palette?: string[]; svg?: string} = {};
    if (jsonMatch) {
      try {
        parsed = JSON.parse(jsonMatch[1]) as typeof parsed;
      } catch {
        // Fall through to raw SVG extraction
      }
    }

    const candidateSvg = parsed.svg || raw;
    const cleanSvg = sanitizeSvgMarkup(candidateSvg, width, height);
    if (!cleanSvg) {
      res.status(502).json({error: 'Could not render valid artwork for that prompt. Try rephrasing slightly.'});
      return;
    }

    res.json({
      title:
        typeof parsed.title === 'string' && parsed.title.trim()
          ? parsed.title.trim().slice(0, 64)
          : prompt.slice(0, 48),
      description:
        typeof parsed.description === 'string' && parsed.description.trim()
          ? parsed.description.trim().slice(0, 220)
          : `${style} illustration inspired by “${prompt.slice(0, 80)}”.`,
      style,
      aspectRatio: ratio,
      palette: extractHexPalette(cleanSvg, parsed.palette),
      svg: cleanSvg,
    });
  } catch (err) {
    const status = isRateLimitError(err) ? 429 : 500;
    const message =
      status === 429
        ? 'Rate limit reached right now—please wait a few seconds and try again.'
        : 'Could not generate artwork right now.';
    res.status(status).json({error: message});
  }
});

app.post('/api/studio/music', aiActionLimiter, async (req, res) => {
  try {
    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim().slice(0, 500) : '';
    const genre =
      typeof req.body?.genre === 'string' && req.body.genre.trim()
        ? req.body.genre.trim().slice(0, 40)
        : 'Lo-Fi Chill';
    const customLyrics =
      typeof req.body?.customLyrics === 'string' ? req.body.customLyrics.trim().slice(0, 20000) : '';
    const includeVocals = req.body?.includeVocals !== false;

    if (!prompt) {
      res.status(400).json({error: 'Please describe the mood, instruments, or song you want Aria to compose.'});
      return;
    }

    if (!process.env.GEMINI_API_KEY) {
      res.json(buildFallbackComposition(prompt, genre));
      return;
    }

    const lyricsInstruction = !includeVocals
      ? '- "lyrics": "" (instrumental only)'
      : customLyrics
        ? `- "lyrics": use these exact user lyrics verbatim: ${JSON.stringify(customLyrics)}`
        : '- "lyrics": 6-8 punchy, rhythmic, emotional, radio-worthy song lines (short verse + memorable chorus hook, natural phrasing for vocal delivery, no stage directions like [Chorus])';

    const musicPrompt = [
      `Produce a modern, radio-quality 4-bar looping instrumental arrangement (32 eighth-note steps, indices 0–31) plus song lyrics for: "${prompt}"`,
      `Target genre / vibe: ${genre}`,
      'Make it sound lush, dynamic, and professional—use rich 7th/9th chord voicings, syncopated pocket drum grooves, warm driving basslines, and a memorable catchy top-line melody.',
      'Return strict valid JSON ONLY with keys:',
      '- "title": short catchy radio-single title',
      '- "genre": genre label',
      '- "mood": 2-4 words',
      '- "musicalKey": e.g. "F minor", "A minor", "Eb major", or "G major"',
      '- "bpm": integer 68-155 fitting the genre tightly',
      '- "synth": one of "lofi","synthwave","ambient","acoustic","hiphop","chiptune","piano","funk"',
      lyricsInstruction,
      '- "chords": array of 4 rich chord objects covering steps 0,8,16,24: [{"step":0,"duration":8,"label":"Fm9","notes":["F3","Ab3","C4","Eb4","G4"]},...]',
      '- "bass": array of 8-14 syncopated groove notes locked to chord roots/fifths: [{"step":0,"note":"F2","duration":5,"velocity":0.92},...]',
      '- "melody": array of 10-18 expressive, singable hook notes in key (leave breathing room between phrases): [{"step":0,"note":"C5","duration":2,"velocity":0.85},...]',
      '- "drums": {"kick":[...],"snare":[...],"hihat":[...],"clap":[...]} (step numbers 0..31 with realistic pocket groove)',
    ].join('\n');

    const interaction = await ai.interactions.create(
      {
        model: 'gemini-3.5-flash-lite',
        input: [{type: 'user_input', content: [{type: 'text', text: musicPrompt}]}],
        system_instruction:
          'You are a chart-topping music producer, songwriter, and arranger. Write rich 7th/9th chord progressions, deep pocket drum grooves, memorable melodies, and evocative radio-style lyrics in strict JSON only.',
        generation_config: {thinking_level: 'low'},
        store: false,
      },
      {timeout_ms: 40000}
    );

    const raw = (interaction.output_text ?? '').trim();
    const jsonMatch =
      raw.match(/```json\s*([\s\S]*?)\s*```/i) || raw.match(/(\{[\s\S]*\})/);
    if (!jsonMatch) {
      res.json(buildFallbackComposition(prompt, genre));
      return;
    }

    const parsed = JSON.parse(jsonMatch[1]) as Record<string, unknown>;
    const normalized = normalizeMusicComposition(parsed, prompt, genre);
    if (customLyrics && includeVocals) {
      normalized.lyrics = customLyrics;
    }
    res.json(normalized);
  } catch (err) {
    if (isRateLimitError(err)) {
      res.status(429).json({
        error: 'Rate limit reached right now—please wait a few seconds and try composing again.',
      });
      return;
    }
    const fallbackPrompt =
      typeof req.body?.prompt === 'string' ? req.body.prompt : 'Evening Sketch';
    const fallbackGenre =
      typeof req.body?.genre === 'string' ? req.body.genre : 'Lo-Fi Chill';
    res.json(buildFallbackComposition(fallbackPrompt, fallbackGenre));
  }
});

app.post('/api/studio/vocals', aiActionLimiter, async (req, res) => {
  try {
    const rawLyrics = typeof req.body?.lyrics === 'string' ? req.body.lyrics.trim() : '';
    const lyrics = rawLyrics
      .replace(/\[[^\]]{1,24}\]/g, '')
      .replace(/\s*\n\s*/g, ' ... ')
      .trim()
      .slice(0, 4000);

    if (!lyrics) {
      res.status(400).json({error: 'No lyrics provided to perform.'});
      return;
    }
    if (!process.env.GEMINI_API_KEY) {
      res.status(503).json({error: 'Vocal studio credentials are not configured on the server.'});
      return;
    }

    const allowedVoices = new Set(['Kore', 'Zephyr', 'Puck', 'Charon', 'Fenrir']);
    const voice =
      typeof req.body?.voice === 'string' && allowedVoices.has(req.body.voice)
        ? req.body.voice
        : 'Kore';
    const genre = typeof req.body?.genre === 'string' ? req.body.genre.toLowerCase() : '';
    const mood = typeof req.body?.mood === 'string' ? req.body.mood.trim() : 'expressive';

    let styleDirection = `Warm, soulful, rhythmic radio vocalist performing lyrics with smooth melodic phrasing, breathy emotion, and a steady musical cadence (${mood}).`;
    if (/hip[\s-]?hop|rap|trap/.test(genre)) {
      styleDirection = `Confident, smooth modern hip-hop recording artist delivering rhythmic lyrical flow right on beat with crisp diction and studio swagger (${mood}).`;
    } else if (/synthwave|retro|funk|pop/.test(genre)) {
      styleDirection = `Charismatic, bright radio pop vocalist performing catchy upbeat lyrics with smooth melodic energy and studio polish (${mood}).`;
    } else if (/ambient|ballad|piano|lofi|lo-fi/.test(genre)) {
      styleDirection = `Intimate, velvety late-night indie vocalist softly performing poetic lyrics with tender phrasing and gentle rhythm (${mood}).`;
    }

    const interaction = await audioAi.interactions.create(
      {
        model: 'gemini-3.8-flash-lite-tts',
        input: [
          {
            type: 'text',
            text: lyrics,
            annotations: [
              {
                type: 'speech_metadata',
                style: styleDirection,
              },
            ],
          },
        ],
        response_format: {type: 'audio'},
        generation_config: {
          speech_config: [
            {
              language: 'en-US',
              voice,
            },
          ],
        },
        store: false,
      },
      {timeout_ms: 40000}
    );

    const audio = interaction.output_audio;
    if (!audio?.data) {
      res.status(502).json({error: 'Vocal studio did not return audio for these lyrics.'});
      return;
    }

    const wavBuffer = Buffer.from(audio.data, 'base64');
    res
      .status(200)
      .set('Content-Type', audio.mime_type || 'audio/wav')
      .set('Content-Length', String(wavBuffer.length))
      .set('Cache-Control', 'no-store')
      .send(wavBuffer);
  } catch (err) {
    const status = isRateLimitError(err) ? 429 : 500;
    const message =
      status === 429
        ? 'Vocal studio is briefly rate-limited—try regenerating vocals in a few seconds.'
        : 'Could not generate vocal track right now.';
    res.status(status).json({error: message});
  }
});

app.post('/api/studio/local/health', proxyHealthLimiter, async (req, res) => {
  try {
    const endpointUrl =
      typeof req.body?.endpointUrl === 'string' ? req.body.endpointUrl.trim().slice(0, 400) : '';
    const engine: 'acestep' | 'custom' = req.body?.engine === 'custom' ? 'custom' : 'acestep';
    if (!endpointUrl) {
      res.status(400).json({ok: false, error: 'Please enter a server URL to test.'});
      return;
    }
    const result = await checkLocalMusicHealth(endpointUrl, engine);
    res.json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    const isBlockedLocal = /local|internal|private|reserved/i.test(msg);
    res.status(400).json({
      ok: false,
      code: isBlockedLocal ? 'LOCAL_URL_BLOCKED' : 'INVALID_URL',
      error: isBlockedLocal
        ? 'The cloud server cannot reach localhost or private IPs directly. Use direct browser mode on your PC or paste an https:// Cloudflare/ngrok tunnel URL.'
        : 'Please enter a valid public https:// tunnel URL.',
    });
  }
});

app.post('/api/studio/local/generate', proxyHealthLimiter, async (req, res) => {
  try {
    const endpointUrl =
      typeof req.body?.endpointUrl === 'string' ? req.body.endpointUrl.trim().slice(0, 400) : '';
    const engine: 'acestep' | 'custom' = req.body?.engine === 'custom' ? 'custom' : 'acestep';
    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim().slice(0, 1200) : '';
    const lyrics = typeof req.body?.lyrics === 'string' ? req.body.lyrics.trim().slice(0, 20000) : '';
    const rawDuration = Number(req.body?.durationSeconds);
    const durationSeconds = Number.isFinite(rawDuration)
      ? Math.max(15, Math.min(240, Math.round(rawDuration)))
      : 60;

    if (!endpointUrl) {
      res.status(400).json({error: 'Please enter your GPU music server URL.'});
      return;
    }
    if (!prompt) {
      res.status(400).json({error: 'Please describe the song style or mood.'});
      return;
    }

    const {buffer, mimeType} = await generateViaLocalMusicProxy({
      endpointUrl,
      engine,
      prompt,
      lyrics,
      durationSeconds,
    });

    res
      .status(200)
      .set('Content-Type', mimeType)
      .set('Content-Length', String(buffer.length))
      .set('Cache-Control', 'no-store')
      .send(buffer);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    const isBlockedLocal = /local|internal|private|reserved/i.test(msg);
    res.status(isBlockedLocal ? 400 : 502).json({
      code: isBlockedLocal ? 'LOCAL_URL_BLOCKED' : 'PROXY_ERROR',
      error: isBlockedLocal
        ? 'The cloud server cannot reach localhost or private IPs directly. Use direct browser mode on your PC or paste an https:// Cloudflare/ngrok tunnel URL.'
        : 'Could not generate audio from the tunnel URL.',
    });
  }
});

app.post('/api/learn', aiActionLimiter, async (req, res) => {
  try {
    const {query, url, category, providerConfig} = req.body ?? {};
    const result = await synthesizeWebTopic({query, url, category, providerConfig});
    res.json(result);
  } catch (err) {
    const safeMsg = toSafeApiError(err, 'Unable to learn from that source right now.');
    const status = /No readable/i.test(safeMsg) ? 404 : isRateLimitError(err) ? 429 : 400;
    res.status(status).json({error: safeMsg});
  }
});

const FEEDBACK_DIR = path.resolve(__dirname, '.aria-data');
const FEEDBACK_FILE = path.join(FEEDBACK_DIR, 'feedback.json');
const ALLOWED_FEEDBACK_CATEGORIES = new Set([
  'Feature Request',
  'Feedback',
  'Bug Report',
  'Licensing',
]);
const DEFAULT_FEEDBACK_EMAIL = 'jdharris7@cougars.ccis.edu';
const feedbackRateLimiter = apiRateLimiter(10, 60 * 60 * 1000);

function stripHeaderBreaks(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function saveFeedbackEntry(entry: {
  id: string;
  name: string;
  email: string;
  category: string;
  message: string;
  appName: string;
  createdAt: string;
  deliveredViaEmail: boolean;
}): void {
  fs.mkdirSync(FEEDBACK_DIR, {recursive: true});
  let existing: Array<Record<string, unknown>> = [];
  if (fs.existsSync(FEEDBACK_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(FEEDBACK_FILE, 'utf8'));
      if (Array.isArray(parsed)) existing = parsed;
    } catch {
      existing = [];
    }
  }
  existing.unshift(entry);
  fs.writeFileSync(FEEDBACK_FILE, JSON.stringify(existing.slice(0, 200), null, 2), 'utf8');
}

app.post('/api/feedback', feedbackRateLimiter, async (req, res) => {
  try {
    const raw = req.body ?? {};
    const name = typeof raw.name === 'string' ? stripHeaderBreaks(raw.name).slice(0, 80) : '';
    const email = typeof raw.email === 'string' ? stripHeaderBreaks(raw.email).slice(0, 120) : '';
    const category =
      typeof raw.category === 'string' && ALLOWED_FEEDBACK_CATEGORIES.has(raw.category)
        ? raw.category
        : 'Feedback';
    const message = typeof raw.message === 'string' ? raw.message.trim().slice(0, 2000) : '';
    const appName =
      typeof raw.appName === 'string' ? stripHeaderBreaks(raw.appName).slice(0, 40) || 'Aria' : 'Aria';

    if (!message || message.length < 3) {
      res.status(400).json({error: 'Please enter at least a few words for your message.'});
      return;
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      res.status(400).json({error: 'Please enter a valid reply email address or leave it blank.'});
      return;
    }

    const cleanEnv = (v?: string) => (v ?? '').trim().replace(/^["']|["']$/g, '').trim();
    const toEmail = cleanEnv(process.env.FEEDBACK_TO_EMAIL) || DEFAULT_FEEDBACK_EMAIL;
    const subject = `[${appName}] ${category}${name ? ` from ${name}` : ''}`;
    const bodyText = [
      `Category: ${category}`,
      `From: ${name || 'Anonymous'}`,
      email ? `Reply-To: ${email}` : 'Reply-To: (not provided)',
      '',
      message,
    ].join('\n');
    const mailtoUrl = `mailto:${toEmail}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(bodyText)}`;

    let deliveredViaEmail = false;
    let emailError: string | undefined;
    const resendApiKey = cleanEnv(process.env.RESEND_API_KEY);
    if (!resendApiKey) {
      emailError = 'Automatic email delivery is not configured on this server.';
    } else {
      try {
        let fromEmail = cleanEnv(process.env.FEEDBACK_FROM_EMAIL) || 'onboarding@resend.dev';
        if (fromEmail.toLowerCase() === 'onboarding@resend.de') {
          fromEmail = 'onboarding@resend.dev';
        }
        const emailRes = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${resendApiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            from: fromEmail,
            to: [toEmail],
            subject,
            text: bodyText,
            ...(email ? {reply_to: email} : {}),
          }),
        });
        if (emailRes.ok) {
          deliveredViaEmail = true;
        } else {
          emailError = `Email service declined delivery (HTTP ${emailRes.status}).`;
        }
      } catch {
        emailError = 'Email service could not be reached.';
      }
    }

    const entry = {
      id: `fb-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
      name,
      email,
      category,
      message,
      appName,
      createdAt: new Date().toISOString(),
      deliveredViaEmail,
    };
    saveFeedbackEntry(entry);

    res.json({
      ok: true,
      id: entry.id,
      deliveredViaEmail,
      ...(emailError ? {emailError} : {}),
      mailtoUrl,
      message: deliveredViaEmail
        ? `Sent directly to ${toEmail}. Thank you for your feedback!`
        : emailError
          ? `Saved locally, but automatic email did not go through: ${emailError} You can tap "Open in Email App" to send it directly to ${toEmail}.`
          : `Your message was saved for Justin Harris. Tap "Open in Email App" to also send it directly to ${toEmail}.`,
    });
  } catch {
    res.status(500).json({error: 'Unable to save feedback right now.'});
  }
});

app.post('/api/chat', aiActionLimiter, async (req, res) => {
  try {
    const {
      message,
      history,
      facts,
      knowledgeNotes,
      personaName,
      personaPrompt,
      responseLength,
      newsEnabled,
      newsTopics,
      webSearchEnabled,
      focusArticle,
      studyMode,
      studySubject,
      studyStyle,
      techMode,
      techTopic,
      techStyle,
      providerConfig,
      images,
    } = req.body ?? {};

    const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
    const incomingImages = Array.isArray(images) ? images : [];
    const safeImages: Array<{mimeType: string; data: string}> = incomingImages
      .map((img) => {
        if (!img || typeof img.mimeType !== 'string' || typeof img.data !== 'string') return null;
        const normalizedMime =
          img.mimeType.toLowerCase() === 'image/jpg' ? 'image/jpeg' : img.mimeType.toLowerCase();
        const cleanedData = img.data.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/i, '');
        if (
          !ALLOWED_IMAGE_MIMES.has(normalizedMime) ||
          cleanedData.length === 0 ||
          cleanedData.length > 4_500_000
        ) {
          return null;
        }
        return {mimeType: normalizedMime, data: cleanedData};
      })
      .filter((img): img is {mimeType: string; data: string} => img !== null)
      .slice(0, 3);

    if (incomingImages.length > 0 && safeImages.length === 0) {
      res.status(400).json({
        error: 'The attached image could not be processed. Try a JPG, PNG, WebP, or GIF under 3MB.',
      });
      return;
    }

    const effectiveMessage =
      typeof message === 'string' && message.trim().length > 0
        ? message.trim()
        : safeImages.length > 0
          ? 'Please read this image carefully, explain what is shown, and solve any question or problem in it with the correct answer.'
          : '';

    if (!effectiveMessage) {
      res.status(400).json({error: 'Message or image is required.'});
      return;
    }

    const chosenProvider = providerConfig?.provider || 'gemini';
    if (chosenProvider === 'gemini' && !process.env.GEMINI_API_KEY) {
      res.status(503).json({
        error: 'Service credentials are not configured yet. Please check your environment settings or switch to local Ollama / LM Studio.',
      });
      return;
    }

    const isStudy = studyMode === true;
    const isTech = !isStudy && techMode === true;
    const useNews = !isStudy && !isTech && newsEnabled !== false;
    const useWebSearch = webSearchEnabled !== false;
    const validTopics = Array.isArray(newsTopics)
      ? newsTopics.filter((t): t is NewsTopic => isValidTopic(t))
      : (['top', 'world', 'tech'] as NewsTopic[]);

    const safeFocus: NewsStory | null =
      !isStudy &&
      !isTech &&
      focusArticle &&
      typeof focusArticle.title === 'string' &&
      typeof focusArticle.url === 'string' &&
      isSafeHttpUrl(focusArticle.url)
        ? {
            id: String(focusArticle.id || 'focus'),
            title: focusArticle.title.slice(0, 180),
            summary: typeof focusArticle.summary === 'string' ? focusArticle.summary.slice(0, 300) : '',
            url: focusArticle.url,
            source: typeof focusArticle.source === 'string' ? focusArticle.source.slice(0, 60) : 'News',
            topic: isValidTopic(focusArticle.topic) ? focusArticle.topic : 'top',
            publishedAt: new Date().toISOString(),
          }
        : null;

    const briefing = useNews ? getCachedBriefingFast(validTopics) : [];
    const clientNotes = Array.isArray(knowledgeNotes) ? knowledgeNotes : [];
    const clientTopics = new Set(
      clientNotes.map((k: {topic?: string}) => String(k?.topic || '').toLowerCase())
    );
    const serverBackgroundNotes = autonomousLearner
      .getAllNotes()
      .filter((n) => !clientTopics.has(n.topic.toLowerCase()))
      .map((n) => ({
        topic: n.topic,
        category: n.category,
        summary: n.summary,
        keyPoints: n.keyPoints,
      }));
    const relevantKnowledge =
      isStudy || isTech
        ? []
        : selectRelevantKnowledge(effectiveMessage, [...clientNotes, ...serverBackgroundNotes]);
    const focusExcerpt = safeFocus
      ? await fetchTrustedArticleExcerpt(safeFocus.url).catch(() => '')
      : '';

    const baseSystemInstruction = isTech
      ? buildTechSystemInstruction(personaName, techTopic, techStyle, useWebSearch)
      : isStudy
        ? buildStudySystemInstruction(personaName, studySubject, studyStyle, useWebSearch)
        : buildSystemInstruction(
            personaName,
            personaPrompt,
            facts,
            responseLength,
            briefing,
            focusExcerpt,
            useWebSearch,
            relevantKnowledge,
            safeFocus
          );

    const selfLessons = isStudy || isTech ? [] : selfTrainer.getLessonsForPrompt(6);
    const knownDatasets = isStudy || isTech ? [] : autonomousLearner.getDiscoveredDatasets(8);
    const datasetBlock =
      knownDatasets.length > 0
        ? `\n\nOpen Training Datasets Discovered From the Web:\n${knownDatasets
            .map(
              (d) =>
                `- ${d.name} (${d.source}, ${d.task}, license: ${d.license}): ${d.summary.slice(0, 140)}`
            )
            .join('\n')}`
        : '';
    const lessonBlock =
      selfLessons.length > 0
        ? `\n\nSelf-Training Distilled Lessons (apply naturally when relevant):\n${selfLessons
            .map((l) => `- ${l}`)
            .join('\n')}`
        : '';

    const systemInstruction =
      safeImages.length > 0
        ? `${baseSystemInstruction}${lessonBlock}${datasetBlock}\n\nImage Analysis & Problem-Solving Instructions:\n- Read every visible word, number, symbol, equation, label, error message, or diagram in the attached image(s) carefully.\n- If the image contains a question, homework problem, math equation, form, label, or troubleshooting screen, solve it accurately and double-check your reasoning before stating the final answer.\n- Give the clear, correct answer first or prominently, followed by concise step-by-step reasoning so it is easy to follow.\n- If any part of the image is blurry, cropped, or ambiguous, say exactly what is unclear instead of guessing.`
        : `${baseSystemInstruction}${lessonBlock}${datasetBlock}`;

    const safeHistory = Array.isArray(history)
      ? history
          .filter(
            (item) =>
              item &&
              (item.role === 'user' || item.role === 'assistant') &&
              typeof item.text === 'string' &&
              item.text.trim().length > 0
          )
          .slice(-16)
      : [];

    type InteractionStepInput = Record<string, unknown>;
    let conversationInput: InteractionStepInput[] = safeHistory.map((item) =>
      item.role === 'user'
        ? {
            type: 'user_input',
            content: [{type: 'text', text: item.text.trim().slice(0, 2000)}],
          }
        : {
            type: 'model_output',
            content: [{type: 'text', text: item.text.trim().slice(0, 2000)}],
          }
    );
    conversationInput.push({
      type: 'user_input',
      content: [
        ...safeImages.map((img) => ({
          type: 'image',
          mime_type: img.mimeType,
          data: img.data,
        })),
        {type: 'text', text: effectiveMessage.slice(0, 2000)},
      ],
    });

    const webSources: Array<{title: string; url: string; source: string}> = [];
    const seenSourceUrls = new Set<string>();
    const addWebSource = (entry: {title: string; url: string; source: string}) => {
      if (!isSafeHttpUrl(entry.url)) return;
      const key = entry.url.replace(/\/+$/, '').toLowerCase();
      if (seenSourceUrls.has(key) || webSources.length >= 4) return;
      seenSourceUrls.add(key);
      webSources.push(entry);
    };

    let searchQuery: string | undefined;

    // Handle local models (Ollama, LM Studio, OpenAI-compatible)
    if (chosenProvider !== 'gemini') {
      let augmentedInstruction = systemInstruction;

      const asksSearch =
        useWebSearch &&
        /\b(search|look up|who is|what is|tell me about|research|latest|weather|news|http|https)\b/i.test(effectiveMessage);

      if (asksSearch) {
        searchQuery = effectiveMessage.slice(0, 100);
        const results = await performWebSearch(effectiveMessage).catch(() => []);
        for (const item of results.slice(0, 3)) {
          addWebSource({title: item.title, url: item.url, source: item.source});
        }
        if (results.length > 0) {
          augmentedInstruction += `\n\nLive Search Information Retrieved:\n${results
            .slice(0, 4)
            .map((r) => `- [${r.source}] ${r.title}: ${r.snippet}`)
            .join('\n')}\nWeave these verified facts into your reply naturally.`;
        }
      }

      const completion = await runProviderChat({
        config: providerConfig || {},
        systemInstruction: augmentedInstruction,
        history: safeHistory,
        message: effectiveMessage,
        images: safeImages,
      });

      const parsed = parseCompanionReply(completion.text);
      const newsSources = useNews ? selectRelevantSources(effectiveMessage, briefing, safeFocus) : [];
      const mergedSources = webSources.length > 0 ? webSources : newsSources;

      res.json({
        ...parsed,
        newMemories: isStudy || isTech ? [] : parsed.newMemories,
        sources: mergedSources,
        ...(searchQuery ? {searchQuery} : {}),
        usedProvider: completion.usedProvider,
        usedModel: completion.usedModel,
      });
      return;
    }

    const activeGeminiModel = safeImages.length > 0 ? 'gemini-helium' : 'gemini-3.5-flash-lite';
    const requestOptions = safeImages.length > 0 ? IMAGE_CHAT_REQUEST_OPTIONS : CHAT_REQUEST_OPTIONS;
    let interaction = await ai.interactions.create(
      {
        model: activeGeminiModel,
        input: conversationInput as Parameters<typeof ai.interactions.create>[0]['input'],
        system_instruction: systemInstruction,
        ...(useWebSearch ? {tools: SEARCH_TOOLS} : {}),
        generation_config: {
          thinking_level: safeImages.length > 0 ? 'medium' : 'minimal',
        },
        store: false,
      },
      requestOptions
    );

    if (useWebSearch) {
      for (let round = 0; round < 2; round += 1) {
        const steps = Array.isArray(interaction.steps) ? interaction.steps : [];
        const functionCalls = steps.filter(
          (step): step is {type: 'function_call'; id: string; name: string; arguments: Record<string, unknown>} =>
            step.type === 'function_call'
        );

        if (functionCalls.length === 0) break;

        const resultSteps = await Promise.all(
          functionCalls.slice(0, 3).map(async (call) => {
            if (call.name === 'searchWeb') {
              const q = typeof call.arguments?.query === 'string' ? call.arguments.query.trim() : '';
              if (q && !searchQuery) searchQuery = q;
              const results = await performWebSearch(q).catch(() => []);
              for (const item of results.slice(0, 3)) {
                addWebSource({title: item.title, url: item.url, source: item.source});
              }
              return {
                type: 'function_result' as const,
                call_id: call.id,
                name: call.name,
                result: JSON.stringify({
                  query: q,
                  results: results.slice(0, 6),
                  note:
                    results.length === 0
                      ? 'No live search results were returned for this query.'
                      : undefined,
                }),
              };
            }

            if (call.name === 'readWebPage') {
              const targetUrl = typeof call.arguments?.url === 'string' ? call.arguments.url.trim() : '';
              try {
                const page = await scrapePublicWebPage(targetUrl);
                addWebSource({title: page.title, url: page.url, source: page.source});
                return {
                  type: 'function_result' as const,
                  call_id: call.id,
                  name: call.name,
                  result: JSON.stringify({
                    url: page.url,
                    title: page.title,
                    description: page.description,
                    excerpt: page.excerpt.slice(0, 2600),
                  }),
                };
              } catch (pageErr) {
                return {
                  type: 'function_result' as const,
                  call_id: call.id,
                  name: call.name,
                  is_error: true,
                  result: JSON.stringify({
                    error: toSafeApiError(pageErr, 'Unable to read that webpage.'),
                  }),
                };
              }
            }

            if (call.name === 'getWeather') {
              const location =
                typeof call.arguments?.location === 'string' ? call.arguments.location.trim() : '';
              if (location && !searchQuery) searchQuery = `Weather in ${location}`;
              const weather = await fetchWeather(location).catch(() => ({
                error: 'Weather lookup failed.',
              }));
              if ('location' in weather) {
                addWebSource({
                  title: `Weather in ${weather.location}: ${weather.temperatureF}°F, ${weather.condition}`,
                  url: weather.sourceUrl,
                  source: 'Open-Meteo',
                });
              }
              return {
                type: 'function_result' as const,
                call_id: call.id,
                name: call.name,
                result: JSON.stringify(weather),
              };
            }

            return {
              type: 'function_result' as const,
              call_id: call.id,
              name: call.name,
              is_error: true,
              result: JSON.stringify({error: `Unknown tool: ${call.name}`}),
            };
          })
        );

        conversationInput = [
          ...conversationInput,
          ...(steps as unknown as InteractionStepInput[]),
          ...resultSteps,
        ];

        const isLastRound = round === 1;
        interaction = await ai.interactions.create(
          {
            model: activeGeminiModel,
            input: conversationInput as Parameters<typeof ai.interactions.create>[0]['input'],
            system_instruction: isLastRound
              ? `${systemInstruction}\n\nYou now have enough tool results. Answer the user naturally and directly using the information above without calling any more tools.`
              : systemInstruction,
            ...(isLastRound ? {} : {tools: SEARCH_TOOLS}),
            generation_config: {
              thinking_level: safeImages.length > 0 ? 'low' : 'minimal',
            },
            store: false,
          },
          requestOptions
        );
      }
    }

    let rawText = (interaction.output_text ?? '').trim();
    if (!rawText && useWebSearch && webSources.length > 0) {
      const fallbackInteraction = await ai.interactions.create(
        {
          model: activeGeminiModel,
          input: [
            ...conversationInput,
            {
              type: 'user_input',
              content: [
                {
                  type: 'text',
                  text: 'Please answer my question now using the information you just looked up.',
                },
              ],
            },
          ] as Parameters<typeof ai.interactions.create>[0]['input'],
          system_instruction: `${systemInstruction}\n\nAnswer directly from the retrieved results without calling any tools.`,
          generation_config: {
            thinking_level: safeImages.length > 0 ? 'low' : 'minimal',
          },
          store: false,
        },
        requestOptions
      );
      rawText = (fallbackInteraction.output_text ?? '').trim();
    }

    if (!rawText) {
      res.status(502).json({error: 'No reply was generated. Please try again.'});
      return;
    }

    const parsed = parseCompanionReply(rawText);
    const newsSources = useNews ? selectRelevantSources(effectiveMessage, briefing, safeFocus) : [];
    const mergedSources = webSources.length > 0 ? webSources : newsSources;
    res.json({
      ...parsed,
      newMemories: isStudy || isTech ? [] : parsed.newMemories,
      sources: mergedSources,
      ...(searchQuery ? {searchQuery} : {}),
      usedProvider: 'gemini',
      usedModel: activeGeminiModel,
    });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : '';
    const rateLimited = isRateLimitError(err);
    if (rateLimited) {
      res.status(429).json({error: 'Conversation service is temporarily busy. Please try again in a moment.'});
      return;
    }
    const isAuthOrConfig = /API_KEY|PERMISSION_DENIED/i.test(rawMsg);
    const safeMsg = toSafeApiError(
      err,
      isAuthOrConfig
        ? 'Conversation service credentials are unavailable.'
        : 'Unable to reach the conversation service right now.'
    );
    res.status(isAuthOrConfig ? 403 : 502).json({error: safeMsg});
  }
});

app.post('/api/tts', aiActionLimiter, async (req, res) => {
  try {
    const {text, voice, mood} = req.body ?? {};
    if (typeof text !== 'string' || !text.trim()) {
      res.status(400).json({error: 'Text is required for speech synthesis.'});
      return;
    }

    if (!process.env.GEMINI_API_KEY) {
      res.status(503).json({error: 'Voice service credentials are not configured.'});
      return;
    }

    if (Date.now() < ttsCooldownUntil) {
      res.status(429).json({error: 'Studio voice rate limit active; use device voice.'});
      return;
    }

    const chosenVoice = typeof voice === 'string' && ALLOWED_VOICES.has(voice) ? voice : 'Kore';
    const styleByMood: Record<string, string> = {
      neutral: 'Warm, relaxed, natural conversational tone',
      happy: 'Warm, smiling, light and cheerful conversational tone',
      playful: 'Lighthearted, teasing, playful and expressive tone',
      thoughtful: 'Calm, reflective, intimate and gentle tone',
      relaxed: 'Soft, calm, unhurried and cozy tone',
      surprised: 'Bright, genuinely curious and animated tone',
      sad: 'Soft, empathetic, tender and subdued tone',
    };
    const style = (typeof mood === 'string' && styleByMood[mood]) || styleByMood.neutral;

    const interaction = await audioAi.interactions.create(
      {
        model: 'gemini-3.8-flash-lite-tts',
        input: [
          {
            type: 'text',
            text: text.trim().slice(0, 1000),
            annotations: [
              {
                type: 'speech_metadata',
                style,
              },
            ],
          },
        ],
        response_format: {type: 'audio'},
        generation_config: {
          speech_config: [
            {
              language: 'en-US',
              voice: chosenVoice,
            },
          ],
        },
        store: false,
      },
      TTS_NO_RETRY_OPTIONS
    );

    const audio = interaction.output_audio;
    if (!audio?.data) {
      res.status(502).json({error: 'Speech synthesis returned no audio.'});
      return;
    }

    res.json({
      audioBase64: audio.data,
      mimeType: audio.mime_type || 'audio/wav',
    });
  } catch (err) {
    const rateLimited = isRateLimitError(err);
    if (rateLimited) {
      ttsCooldownUntil = Date.now() + 5 * 60 * 1000;
    }
    res.status(rateLimited ? 429 : 502).json({
      error: rateLimited
        ? 'Studio voice rate limit active; use device voice.'
        : 'Unable to synthesize speech right now.',
    });
  }
});

app.post('/api/tts-stream', aiActionLimiter, async (req, res) => {
  const abortCtrl = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) {
      abortCtrl.abort();
    }
  });

  try {
    const {text, voice, mood} = req.body ?? {};
    if (typeof text !== 'string' || !text.trim()) {
      res.status(400).json({error: 'Text is required for speech synthesis.'});
      return;
    }

    if (!process.env.GEMINI_API_KEY) {
      res.status(503).json({error: 'Voice service credentials are not configured.'});
      return;
    }

    if (Date.now() < ttsCooldownUntil) {
      res.status(429).json({error: 'Studio voice rate limit active; use device voice.'});
      return;
    }

    const chosenVoice = typeof voice === 'string' && ALLOWED_VOICES.has(voice) ? voice : 'Kore';
    const styleByMood: Record<string, string> = {
      neutral: 'Warm, relaxed, natural conversational tone',
      happy: 'Warm, smiling, light and cheerful conversational tone',
      playful: 'Lighthearted, teasing, playful and expressive tone',
      thoughtful: 'Calm, reflective, intimate and gentle tone',
      relaxed: 'Soft, calm, unhurried and cozy tone',
      surprised: 'Bright, genuinely curious and animated tone',
      sad: 'Soft, empathetic, tender and subdued tone',
    };
    const style = (typeof mood === 'string' && styleByMood[mood]) || styleByMood.neutral;

    const stream = await audioAi.interactions.create(
      {
        model: 'gemini-3.8-flash-lite-tts',
        input: [
          {
            type: 'text',
            text: text.trim().slice(0, 1000),
            annotations: [
              {
                type: 'speech_metadata',
                style,
              },
            ],
          },
        ],
        response_format: {type: 'audio'},
        generation_config: {
          speech_config: [
            {
              language: 'en-US',
              voice: chosenVoice,
            },
          ],
        },
        stream: true,
        store: false,
      },
      {...TTS_NO_RETRY_OPTIONS, signal: abortCtrl.signal}
    );

    let headersSent = false;
    for await (const event of stream) {
      if (abortCtrl.signal.aborted) break;
      if (event.event_type === 'step.delta' && event.delta.type === 'audio' && event.delta.data) {
        if (!headersSent) {
          res.status(200);
          res.setHeader('Content-Type', 'audio/l16;rate=24000;channels=1');
          res.setHeader('Cache-Control', 'no-store');
          res.setHeader('X-Audio-Sample-Rate', '24000');
          res.flushHeaders?.();
          headersSent = true;
        }
        res.write(Buffer.from(event.delta.data, 'base64'));
      }
    }

    if (!headersSent) {
      res.status(502).json({error: 'Speech stream returned no audio.'});
      return;
    }

    res.end();
  } catch (err) {
    if (abortCtrl.signal.aborted) return;
    const rateLimited = isRateLimitError(err);
    if (rateLimited) {
      ttsCooldownUntil = Date.now() + 5 * 60 * 1000;
    }
    if (!res.headersSent) {
      res.status(rateLimited ? 429 : 502).json({
        error: rateLimited
          ? 'Studio voice rate limit active; use device voice.'
          : 'Unable to stream speech right now.',
      });
    } else {
      res.end();
    }
  }
});

// ---------------------------------------------------------------------------
// Beta Invitation Access, Validation, Atomic Redemption & Admin Management
// ---------------------------------------------------------------------------
const betaInvites = new BetaInviteService(
  process.env.BETA_STORE_PATH || path.resolve(__dirname, '.aria-data', 'beta-invites.json')
);
const betaPublicLimiter = createRateLimiter(20, 15 * 60 * 1000, 'api-beta-public');
const betaAdminAuthLimiter = createRateLimiter(15, 15 * 60 * 1000, 'api-beta-admin-auth');
const ADMIN_EMAILS = new Set(['okstateboy2015@gmail.com']);

function loadFirebaseProjectId(): string {
  try {
    const cfgPath = path.resolve(__dirname, 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as {projectId?: string};
      if (typeof parsed.projectId === 'string' && parsed.projectId.trim()) {
        return parsed.projectId.trim();
      }
    }
  } catch {
    // Ignore missing/invalid config
  }
  return '';
}

let cachedGoogleCerts: {certs: Record<string, string>; expiresAt: number} | null = null;

async function getFirebasePublicCerts(): Promise<Record<string, string>> {
  if (cachedGoogleCerts && Date.now() < cachedGoogleCerts.expiresAt) {
    return cachedGoogleCerts.certs;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(
      'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com',
      {signal: controller.signal}
    );
    if (!res.ok) {
      throw new Error('Could not fetch public verification certificates.');
    }
    const cacheHeader = res.headers.get('cache-control') || '';
    const maxAgeMatch = cacheHeader.match(/max-age=(\d+)/i);
    const maxAgeMs = maxAgeMatch ? Number(maxAgeMatch[1]) * 1000 : 30 * 60 * 1000;
    const certs = (await res.json()) as Record<string, string>;
    cachedGoogleCerts = {
      certs,
      expiresAt: Date.now() + Math.max(60_000, maxAgeMs),
    };
    return certs;
  } finally {
    clearTimeout(timer);
  }
}

interface VerifiedFirebaseIdentity {
  uid: string;
  email?: string;
  emailVerified: boolean;
  name?: string;
}

async function verifyFirebaseIdToken(idToken: string): Promise<VerifiedFirebaseIdentity | null> {
  const projectId = loadFirebaseProjectId();
  if (!projectId || !idToken) return null;
  const parts = idToken.split('.');
  if (parts.length !== 3) return null;

  try {
    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')) as {
      alg?: string;
      kid?: string;
    };
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
      aud?: string;
      iss?: string;
      sub?: string;
      exp?: number;
      iat?: number;
      email?: string;
      email_verified?: boolean;
      name?: string;
    };

    if (header.alg !== 'RS256' || !header.kid) return null;
    const nowSec = Math.floor(Date.now() / 1000);
    if (
      payload.aud !== projectId ||
      payload.iss !== `https://securetoken.google.com/${projectId}` ||
      !payload.sub ||
      !payload.exp ||
      payload.exp <= nowSec ||
      (payload.iat && payload.iat > nowSec + 300)
    ) {
      return null;
    }

    const certs = await getFirebasePublicCerts();
    const certPem = certs[header.kid];
    if (!certPem) return null;

    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${parts[0]}.${parts[1]}`);
    verifier.end();
    const valid = verifier.verify(certPem, Buffer.from(parts[2], 'base64url'));
    if (!valid) return null;

    return {
      uid: payload.sub,
      email: typeof payload.email === 'string' ? payload.email : undefined,
      emailVerified: Boolean(payload.email_verified),
      name: typeof payload.name === 'string' ? payload.name : undefined,
    };
  } catch {
    return null;
  }
}

async function resolveAdminActor(req: express.Request): Promise<string | null> {
  const adminHeader = (req.get('x-aria-admin-token') || '').trim();
  const authHeader = req.get('authorization') || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const candidate = adminHeader || bearer;
  if (!candidate) return null;

  const session = betaInvites.verifyAdminSessionToken(candidate);
  if (session) return session.sub;

  if (candidate.split('.').length === 3) {
    const fb = await verifyFirebaseIdToken(candidate);
    if (fb && fb.emailVerified && fb.email && ADMIN_EMAILS.has(fb.email.toLowerCase())) {
      return fb.email;
    }
  }
  return null;
}

async function requireBetaAdmin(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
  const actor = await resolveAdminActor(req);
  if (!actor) {
    res.status(401).json({error: 'Administrator authentication is required.'});
    return;
  }
  res.locals.adminActor = actor;
  next();
}

app.get('/api/beta/status', async (req, res) => {
  try {
    const betaToken = (req.get('x-aria-beta-token') || '').trim();
    const firebaseToken = (req.get('x-firebase-id-token') || '').trim();
    const profileId = typeof req.query.profileId === 'string' ? req.query.profileId : 'default';

    let verifiedFb: VerifiedFirebaseIdentity | null = null;
    if (firebaseToken) {
      verifiedFb = await verifyFirebaseIdToken(firebaseToken);
    }

    const status = betaInvites.getAccessStatus({
      betaToken,
      firebaseUid: verifiedFb?.uid,
      profileId,
    });

    const isAdminUser = Boolean(
      verifiedFb &&
        verifiedFb.emailVerified &&
        verifiedFb.email &&
        ADMIN_EMAILS.has(verifiedFb.email.toLowerCase())
    );

    const isRevokedAccess = status.access?.status === 'revoked';
    const openPreviewAuthorized = !status.inviteGateEnabled && !isRevokedAccess;

    res.json({
      ...status,
      authorized: status.authorized || isAdminUser || openPreviewAuthorized,
      isAdminUser,
      adminAuth: betaInvites.getAdminAuthMode(),
    });
  } catch {
    res.status(500).json({error: 'Unable to verify beta access status right now.'});
  }
});

app.post('/api/beta/validate', betaPublicLimiter, async (req, res) => {
  try {
    const code = typeof req.body?.code === 'string' ? req.body.code : '';
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const result = await betaInvites.validateInviteCode({code, ip});

    if (result.status === 'locked' && result.retryAfterSeconds) {
      res.setHeader('Retry-After', String(result.retryAfterSeconds));
      res.status(429).json(result);
      return;
    }

    res.status(result.valid ? 200 : 400).json(result);
  } catch {
    res.status(500).json({valid: false, status: 'invalid', message: 'Unable to validate code right now.'});
  }
});

app.post('/api/beta/redeem', betaPublicLimiter, async (req, res) => {
  try {
    const code = typeof req.body?.code === 'string' ? req.body.code : '';
    const profileId =
      typeof req.body?.profileId === 'string' ? req.body.profileId.trim().slice(0, 64) : 'default';
    const displayName =
      typeof req.body?.displayName === 'string' ? req.body.displayName.trim().slice(0, 80) : undefined;
    const firebaseToken =
      typeof req.body?.firebaseIdToken === 'string'
        ? req.body.firebaseIdToken.trim()
        : (req.get('x-firebase-id-token') || '').trim();

    let verifiedFb: VerifiedFirebaseIdentity | null = null;
    if (firebaseToken) {
      verifiedFb = await verifyFirebaseIdToken(firebaseToken);
      if (!verifiedFb) {
        res.status(401).json({ok: false, error: 'Google session could not be verified. Please sign in again.'});
        return;
      }
    }

    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const outcome = await betaInvites.redeemInviteCode({
      code,
      ip,
      profileId,
      firebaseUid: verifiedFb?.uid,
      email: verifiedFb?.email,
      displayName: displayName || verifiedFb?.name,
    });

    if (outcome.retryAfterSeconds) {
      res.setHeader('Retry-After', String(outcome.retryAfterSeconds));
    }

    if (!outcome.ok) {
      res.status(outcome.httpStatus).json({ok: false, error: outcome.error});
      return;
    }

    res.status(200).json({
      ok: true,
      betaToken: outcome.betaToken,
      access: outcome.access,
      remainingUses: outcome.remainingUses,
    });
  } catch {
    res.status(500).json({ok: false, error: 'Unable to redeem invitation code right now.'});
  }
});

app.post('/api/beta/associate', betaPublicLimiter, async (req, res) => {
  try {
    const betaToken =
      (req.get('x-aria-beta-token') || '').trim() ||
      (typeof req.body?.betaToken === 'string' ? req.body.betaToken.trim() : '');
    const firebaseToken =
      typeof req.body?.firebaseIdToken === 'string'
        ? req.body.firebaseIdToken.trim()
        : (req.get('x-firebase-id-token') || '').trim();
    const profileId =
      typeof req.body?.profileId === 'string' ? req.body.profileId.trim().slice(0, 64) : undefined;
    const displayName =
      typeof req.body?.displayName === 'string' ? req.body.displayName.trim().slice(0, 80) : undefined;

    if (!betaToken) {
      res.status(400).json({ok: false, error: 'Beta access token is required.'});
      return;
    }

    let verifiedFb: VerifiedFirebaseIdentity | null = null;
    if (firebaseToken) {
      verifiedFb = await verifyFirebaseIdToken(firebaseToken);
      if (!verifiedFb) {
        res.status(401).json({ok: false, error: 'Could not verify Google account token.'});
        return;
      }
    }

    const updated = await betaInvites.associateAccountWithAccess({
      betaToken,
      profileId,
      firebaseUid: verifiedFb?.uid,
      email: verifiedFb?.email,
      displayName: displayName || verifiedFb?.name,
    });

    if (!updated) {
      res.status(404).json({ok: false, error: 'Active beta access record not found.'});
      return;
    }

    res.json({ok: true, access: updated});
  } catch {
    res.status(500).json({ok: false, error: 'Unable to associate beta account right now.'});
  }
});

app.post('/api/beta/admin/claim', betaAdminAuthLimiter, async (req, res) => {
  try {
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
    const session = await betaInvites.claimAdminPasscode(passcode);
    res.status(200).json({ok: true, ...session, adminAuth: betaInvites.getAdminAuthMode()});
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    const safeMsg = /Admin passcode/i.test(msg)
      ? msg
      : 'Unable to configure admin passcode right now.';
    res.status(400).json({ok: false, error: safeMsg});
  }
});

app.post('/api/beta/admin/login', betaAdminAuthLimiter, async (req, res) => {
  try {
    const firebaseToken =
      typeof req.body?.firebaseIdToken === 'string' ? req.body.firebaseIdToken.trim() : '';
    if (firebaseToken) {
      const fb = await verifyFirebaseIdToken(firebaseToken);
      if (fb && fb.emailVerified && fb.email && ADMIN_EMAILS.has(fb.email.toLowerCase())) {
        const session = betaInvites.issueAdminSessionToken(fb.email);
        res.json({ok: true, ...session, email: fb.email});
        return;
      }
      res.status(403).json({ok: false, error: 'Signed-in Google account does not have beta admin access.'});
      return;
    }

    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
    const session = betaInvites.loginWithPasscode(passcode);
    if (!session) {
      res.status(401).json({ok: false, error: 'Invalid administrator credentials.'});
      return;
    }
    res.json({ok: true, ...session});
  } catch {
    res.status(500).json({ok: false, error: 'Unable to authenticate administrator right now.'});
  }
});

app.get('/api/beta/admin/overview', requireBetaAdmin, (_req, res) => {
  res.json(betaInvites.listAdminOverview());
});

app.post('/api/beta/admin/gate', requireBetaAdmin, async (req, res) => {
  const enabled = Boolean(req.body?.enabled);
  const result = await betaInvites.setInviteGateEnabled(enabled);
  res.json({ok: true, ...result});
});

app.post('/api/beta/admin/codes', requireBetaAdmin, async (req, res) => {
  try {
    const {codeId, label, note, maxUses, expiresInDays, expiresAt} = req.body ?? {};
    const created = await betaInvites.createInviteCode({
      codeId: typeof codeId === 'string' ? codeId : undefined,
      label: typeof label === 'string' ? label : undefined,
      note: typeof note === 'string' ? note : undefined,
      maxUses: maxUses !== undefined ? Number(maxUses) : 1,
      expiresInDays: expiresInDays !== undefined ? Number(expiresInDays) : 14,
      expiresAt: typeof expiresAt === 'string' ? expiresAt : undefined,
      createdBy: String(res.locals.adminActor || 'admin'),
    });
    res.status(201).json({ok: true, code: created});
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    const isValidation =
      /Invitation code|Max uses|Expiration|already exists/i.test(msg);
    res.status(isValidation ? 400 : 500).json({
      ok: false,
      error: isValidation ? msg : 'Unable to generate invitation code right now.',
    });
  }
});

app.post('/api/beta/admin/codes/:codeId/revoke', requireBetaAdmin, async (req, res) => {
  const revokeExistingUsers = Boolean(req.body?.revokeExistingUsers);
  const updated = await betaInvites.revokeCode(String(req.params.codeId || ''), revokeExistingUsers);
  if (!updated) {
    res.status(404).json({ok: false, error: 'Invitation code not found.'});
    return;
  }
  res.json({ok: true, code: updated});
});

app.post('/api/beta/admin/access/:accessId/revoke', requireBetaAdmin, async (req, res) => {
  const reason = typeof req.body?.reason === 'string' ? req.body.reason : undefined;
  const ok = await betaInvites.revokeUserAccess(String(req.params.accessId || ''), reason);
  if (!ok) {
    res.status(404).json({ok: false, error: 'Beta access record not found.'});
    return;
  }
  res.json({ok: true});
});

app.post('/api/beta/admin/access/:accessId/restore', requireBetaAdmin, async (req, res) => {
  const ok = await betaInvites.restoreUserAccess(String(req.params.accessId || ''));
  if (!ok) {
    res.status(404).json({ok: false, error: 'Beta access record not found.'});
    return;
  }
  res.json({ok: true});
});

app.all('/api/*', (_req, res) => {
  res.status(404).json({error: 'API endpoint not found.'});
});

app.use(
  (
    err: Error & {status?: number; type?: string},
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    if (res.headersSent) {
      return next(err);
    }
    if (err.type === 'entity.too.large' || err.status === 413) {
      res.status(413).json({error: 'Request payload exceeds the maximum allowed size.'});
      return;
    }
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({error: 'Invalid JSON request body.'});
      return;
    }
    if (req.path.startsWith('/api')) {
      res.status(err.status && err.status >= 400 && err.status < 500 ? err.status : 500).json({
        error: 'An unexpected server error occurred.',
      });
      return;
    }
    res.status(500).send('Internal server error.');
  }
);

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
        watch: null,
      },
      appType: 'spa',
    });

    // Vite 8's client script calls transport.connect() unconditionally even when
    // server.ws is false, which fails in proxied dev environments without HMR WS upgrades.
    app.get('/@vite/client', async (_req, res, next) => {
      try {
        const result = await vite.transformRequest('/@vite/client');
        if (!result) {
          next();
          return;
        }
        const patched = result.code.replace(
          'transport.connect(createHMRHandler(handleMessage));',
          'transport.send = async () => {}; transport.invoke = async () => undefined;'
        );
        res.status(200).type('application/javascript').send(patched);
      } catch (err) {
        next(err);
      }
    });

    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distPath, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('App build not found.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://localhost:${PORT}`);
    void fetchBriefingForTopics(['top', 'world', 'tech']).catch(() => undefined);
    autonomousLearner.start();
    selfTrainer.start();
  });
}

if (!process.env.VITEST) {
  void startServer();
}

export {app, betaInvites};
