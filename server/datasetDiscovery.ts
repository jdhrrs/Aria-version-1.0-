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

export interface DiscoveredPaper {
  title: string;
  url: string;
  summary: string;
  source: 'arXiv' | 'OpenAlex';
  published?: string;
}

export interface RandomWikiDiscovery {
  title: string;
  url: string;
  summary: string;
}

const HF_DISCOVERY_QUERIES = [
  'instruction',
  'reasoning',
  'coding',
  'math',
  'science',
  'medical',
  'question answering',
  'conversation',
  'summarization',
  'multimodal',
  'tool use',
  'finance',
  'legal',
  'physics',
  'synthetic',
];

let hfQueryCursor = 0;

async function fetchWithTimeout(url: string, timeoutMs = 6500, accept = 'application/json'): Promise<Response | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'AriaAutonomousExplorer/1.0 (+https://localhost)',
        Accept: accept,
      },
    });
    if (!res.ok) return null;
    return res;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function cleanText(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function inferDatasetTask(tags: string[]): string {
  const taskTag = tags.find((t) => t.startsWith('task_categories:') || t.startsWith('task_ids:'));
  if (taskTag) {
    return taskTag
      .replace(/^task_(categories|ids):/, '')
      .replace(/-/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase());
  }
  const joined = tags.join(' ').toLowerCase();
  if (/code|python|programming/.test(joined)) return 'Code Generation';
  if (/math|gsm8k|algebra/.test(joined)) return 'Math & Reasoning';
  if (/med|clinical|bio|health/.test(joined)) return 'Medical & Bio';
  if (/vision|image|multimodal|vqa/.test(joined)) return 'Multimodal / Vision';
  if (/chat|dialog|instruction|sft|alpaca/.test(joined)) return 'Instruction Tuning';
  if (/qa|question/.test(joined)) return 'Question Answering';
  if (/summar/.test(joined)) return 'Summarization';
  if (/audio|speech|asr/.test(joined)) return 'Audio & Speech';
  return 'General Pretraining';
}

function inferLicense(tags: string[]): string {
  const licTag = tags.find((t) => t.startsWith('license:'));
  if (licTag) {
    return licTag.replace(/^license:/, '').toUpperCase();
  }
  return 'Check Card';
}

/**
 * Scrapes live trending & topic-diverse open training datasets from Hugging Face Hub API.
 */
export async function fetchHuggingFaceDatasets(limit = 10, rotateQuery = true): Promise<DiscoveredDataset[]> {
  const query = rotateQuery
    ? HF_DISCOVERY_QUERIES[hfQueryCursor++ % HF_DISCOVERY_QUERIES.length]
    : '';
  const params = new URLSearchParams({
    sort: 'downloads',
    direction: '-1',
    limit: String(Math.max(4, Math.min(25, limit))),
  });
  if (query) {
    params.set('search', query);
  }

  const res = await fetchWithTimeout(`https://huggingface.co/api/datasets?${params.toString()}`, 7000);
  if (!res) return [];

  try {
    const rawList = (await res.json()) as Array<{
      id?: string;
      downloads?: number;
      likes?: number;
      description?: string;
      tags?: string[];
      lastModified?: string;
    }>;
    if (!Array.isArray(rawList)) return [];

    const out: DiscoveredDataset[] = [];
    for (const item of rawList) {
      const id = typeof item.id === 'string' ? item.id.trim() : '';
      if (!id) continue;
      const tags = Array.isArray(item.tags) ? item.tags.filter((t): t is string => typeof t === 'string') : [];
      const desc = typeof item.description === 'string' ? cleanText(item.description).slice(0, 320) : '';
      const task = inferDatasetTask(tags);
      const license = inferLicense(tags);
      const downloads = typeof item.downloads === 'number' ? item.downloads : undefined;
      const prettyTags = tags
        .filter((t) => !t.includes(':') && t.length <= 24)
        .slice(0, 5)
        .join(', ');

      out.push({
        id: `hf:${id}`,
        name: id,
        source: 'Hugging Face',
        url: `https://huggingface.co/datasets/${id}`,
        task,
        license,
        downloads,
        summary:
          desc ||
          `Open ${task.toLowerCase()} training dataset on Hugging Face Hub${
            prettyTags ? ` (tags: ${prettyTags})` : ''
          }.`,
        discoveredAt: Date.now(),
        learned: false,
      });
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Discovers recent AI/ML training & dataset papers from arXiv Atom feed.
 */
export async function fetchArxivRecentMLPapers(limit = 8): Promise<DiscoveredPaper[]> {
  const maxResults = Math.max(3, Math.min(15, limit));
  const url = `https://export.arxiv.org/api/query?search_query=cat:cs.CL+OR+cat:cs.LG+OR+cat:cs.AI&sortBy=submittedDate&sortOrder=descending&max_results=${maxResults}`;
  const res = await fetchWithTimeout(url, 8000, 'application/atom+xml,application/xml,text/xml');
  if (!res) return [];

  try {
    const xml = await res.text();
    const entries = xml.match(/<entry>([\s\S]*?)<\/entry>/gi) ?? [];
    const out: DiscoveredPaper[] = [];

    for (const entry of entries) {
      const titleMatch = entry.match(/<title>([\s\S]*?)<\/title>/i);
      const idMatch = entry.match(/<id>([\s\S]*?)<\/id>/i);
      const sumMatch = entry.match(/<summary>([\s\S]*?)<\/summary>/i);
      const pubMatch = entry.match(/<published>([\s\S]*?)<\/published>/i);

      const title = titleMatch ? cleanText(titleMatch[1]).slice(0, 200) : '';
      const rawUrl = idMatch ? cleanText(idMatch[1]) : '';
      const summary = sumMatch ? cleanText(sumMatch[1]).slice(0, 420) : '';
      if (!title || !/^https?:\/\//i.test(rawUrl)) continue;

      out.push({
        title,
        url: rawUrl.replace(/^http:\/\//i, 'https://'),
        summary,
        source: 'arXiv',
        published: pubMatch ? pubMatch[1].trim().slice(0, 10) : undefined,
      });
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Discovers recent open-access dataset & benchmark papers from OpenAlex.
 */
export async function fetchOpenAlexDatasetWorks(limit = 6): Promise<DiscoveredDataset[]> {
  const perPage = Math.max(3, Math.min(12, limit));
  const url = `https://api.openalex.org/works?search=${encodeURIComponent(
    'open training dataset LLM benchmark'
  )}&sort=publication_date:desc&per-page=${perPage}&select=id,title,doi,primary_location,publication_year,cited_by_count`;
  const res = await fetchWithTimeout(url, 6500);
  if (!res) return [];

  try {
    const data = (await res.json()) as {
      results?: Array<{
        id?: string;
        title?: string;
        doi?: string;
        publication_year?: number;
        cited_by_count?: number;
        primary_location?: {landing_page_url?: string; source?: {display_name?: string}};
      }>;
    };
    const out: DiscoveredDataset[] = [];
    for (const work of data.results ?? []) {
      const title = typeof work.title === 'string' ? cleanText(work.title).slice(0, 160) : '';
      const link = work.primary_location?.landing_page_url || work.doi || '';
      if (!title || !/^https?:\/\//i.test(link)) continue;
      const venue = work.primary_location?.source?.display_name || 'OpenAlex Research';
      const year = work.publication_year ? ` (${work.publication_year})` : '';
      out.push({
        id: `oa:${work.id || link}`,
        name: title,
        source: 'OpenAlex',
        url: link,
        task: 'Benchmark / Dataset Paper',
        license: 'Open Access',
        downloads: typeof work.cited_by_count === 'number' ? work.cited_by_count : undefined,
        summary: `Scholarly dataset or benchmark publication in ${venue}${year}.`,
        discoveredAt: Date.now(),
        learned: false,
      });
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Fetches a genuinely random Wikipedia article so Aria explores new corners of knowledge unprompted.
 */
export async function fetchRandomWikipediaTopic(): Promise<RandomWikiDiscovery | null> {
  const res = await fetchWithTimeout('https://en.wikipedia.org/api/rest_v1/page/random/summary', 6000);
  if (!res) return null;

  try {
    const data = (await res.json()) as {
      title?: string;
      extract?: string;
      type?: string;
      content_urls?: {desktop?: {page?: string}};
    };
    if (!data.title || data.type === 'disambiguation') return null;
    const url = data.content_urls?.desktop?.page || '';
    const summary = typeof data.extract === 'string' ? data.extract.trim() : '';
    if (!url || summary.length < 80) return null;

    return {
      title: data.title.trim().slice(0, 140),
      url,
      summary: summary.slice(0, 600),
    };
  } catch {
    return null;
  }
}

const STOP_FOLLOWUPS = new Set([
  'the', 'this', 'that', 'with', 'from', 'into', 'about', 'under', 'over', 'after', 'before',
  'when', 'where', 'which', 'while', 'however', 'therefore', 'overall', 'summary', 'key points',
  'united states', 'new york', 'world war', 'january', 'february', 'march', 'april', 'june',
  'july', 'august', 'september', 'october', 'november', 'december', 'public domain', 'open access',
  'creative commons', 'hugging face', 'wikipedia', 'aria',
]);

/**
 * Extracts promising follow-up concepts from learned notes so Aria branches her own curiosity.
 */
export function extractCuriosityFollowUps(topic: string, text: string, maxItems = 3): string[] {
  const topicLower = topic.toLowerCase();
  const matches = text.match(/\b[A-Z][a-zA-Z0-9-]{2,}(?:\s+[A-Z][a-zA-Z0-9-]{2,}){1,2}\b/g) ?? [];
  const counts = new Map<string, number>();

  for (const raw of matches) {
    const cleaned = raw.trim().replace(/[,.;:!?]+$/, '');
    const lower = cleaned.toLowerCase();
    if (cleaned.length < 6 || cleaned.length > 48) continue;
    if (STOP_FOLLOWUPS.has(lower)) continue;
    if (topicLower.includes(lower) || lower.includes(topicLower)) continue;
    counts.set(cleaned, (counts.get(cleaned) ?? 0) + 1);
  }

  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxItems)
    .map(([phrase]) => phrase);
}
