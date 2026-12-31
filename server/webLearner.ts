import crypto from 'crypto';
import dns from 'dns/promises';
import net from 'net';

export interface ContentQuality {
  score: number; // 0 to 100
  grade: 'high' | 'medium' | 'low';
  wordCount: number;
  readingMinutes: number;
  linkDensity: number;
  reasons: string[];
}

export interface ScrapedPage {
  url: string;
  title: string;
  description: string;
  source: string;
  author?: string;
  publishedDate?: string;
  license?: string;
  excerpt: string;
  fullText?: string;
  contentHash: string;
  quality: ContentQuality;
  isPdf?: boolean;
}

export interface BroadSearchResult {
  title: string;
  url: string;
  snippet: string;
  source: string;
  license?: string;
  author?: string;
  date?: string;
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 169 && b === 254) return true; // Link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true; // Multicast & reserved
  return false;
}

function isPrivateIp(address: string): boolean {
  const cleaned = address.trim().toLowerCase();
  if (!cleaned) return true;

  const v4 = net.isIPv4(cleaned);
  if (v4) return isPrivateIpv4(cleaned);

  if (net.isIPv6(cleaned)) {
    if (cleaned === '::' || cleaned === '::1') return true;
    if (cleaned.startsWith('::ffff:')) {
      const mapped = cleaned.slice('::ffff:'.length);
      if (net.isIPv4(mapped)) return isPrivateIpv4(mapped);
    }
    if (cleaned.startsWith('fc') || cleaned.startsWith('fd')) return true; // ULA
    if (cleaned.startsWith('fe8') || cleaned.startsWith('fe9') || cleaned.startsWith('fea') || cleaned.startsWith('feb')) {
      return true; // Link-local
    }
    if (cleaned.startsWith('ff')) return true; // Multicast
    return false;
  }

  return true;
}

export async function validatePublicHttpUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Please enter a valid web address starting with https:// or http://.');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only http:// and https:// web addresses are supported.');
  }

  if (parsed.username || parsed.password) {
    throw new Error('URLs containing embedded credentials are not allowed.');
  }

  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    throw new Error('Local or internal network addresses cannot be accessed.');
  }

  if (net.isIP(host)) {
    if (isPrivateIp(host)) {
      throw new Error('Private or reserved IP addresses cannot be accessed.');
    }
    return parsed;
  }

  let resolved: Array<{address: string}>;
  try {
    resolved = await dns.lookup(host, {all: true, verbatim: true});
  } catch {
    throw new Error(`Could not resolve domain "${host}".`);
  }

  if (!resolved || resolved.length === 0) {
    throw new Error(`Could not resolve domain "${host}".`);
  }

  for (const record of resolved) {
    if (isPrivateIp(record.address)) {
      throw new Error('That domain resolves to a private network address and cannot be accessed.');
    }
  }

  return parsed;
}

export function decodeHtmlText(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCharCode(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Calculates a normalized SHA-256 fingerprint for duplicate detection.
 */
export function calculateContentHash(text: string): string {
  const normalized = text
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 10000);
  return crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 24);
}

/**
 * Calculates Jaccard token similarity between two texts (0.0 to 1.0).
 */
export function calculateTextSimilarity(textA: string, textB: string): number {
  const tokenize = (t: string) =>
    new Set(
      t
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 4)
    );
  const setA = tokenize(textA);
  const setB = tokenize(textB);
  if (setA.size === 0 || setB.size === 0) return 0;

  let intersection = 0;
  for (const item of setA) {
    if (setB.has(item)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union > 0 ? intersection / union : 0;
}

/**
 * Evaluates substantive content quality, signal-to-noise ratio, and readability.
 */
export function scoreContentQuality(
  text: string,
  html: string,
  paragraphs: string[]
): ContentQuality {
  const words = text.split(/\s+/).filter(Boolean);
  const wordCount = words.length;
  const reasons: string[] = [];
  let score = 50;

  // Word count scoring
  if (wordCount >= 350 && wordCount <= 3500) {
    score += 25;
    reasons.push('Ideal article length for in-depth knowledge');
  } else if (wordCount >= 150) {
    score += 15;
    reasons.push('Moderate document length');
  } else {
    score -= 25;
    reasons.push('Short snippet or stub');
  }

  // Paragraph structure
  if (paragraphs.length >= 4) {
    score += 15;
    reasons.push(`${paragraphs.length} structured body paragraphs`);
  } else if (paragraphs.length >= 2) {
    score += 8;
  } else {
    score -= 10;
    reasons.push('Single unsegmented block of text');
  }

  // Link density penalty
  const linkTextMatches = html.match(/<a\b[^>]*>([\s\S]*?)<\/a>/gi) ?? [];
  const linkWords = linkTextMatches.reduce((acc, match) => {
    return acc + decodeHtmlText(match).split(/\s+/).filter(Boolean).length;
  }, 0);
  const linkDensity = wordCount > 0 ? Math.min(1, linkWords / wordCount) : 0;
  if (linkDensity > 0.45) {
    score -= 30;
    reasons.push('High link density: probable navigation, directory, or portal page');
  } else if (linkDensity < 0.25) {
    score += 10;
    reasons.push('Low link density: high substantive narrative');
  }

  // Lexical diversity (unique words / total words)
  const uniqueWords = new Set(words.map((w) => w.toLowerCase())).size;
  const lexicalRatio = wordCount > 0 ? uniqueWords / wordCount : 0;
  if (lexicalRatio >= 0.38) {
    score += 10;
    reasons.push('Rich vocabulary and diverse phrasing');
  } else if (lexicalRatio < 0.2) {
    score -= 15;
    reasons.push('Repetitive text or keyword stuffing');
  }

  // Clamp 0-100
  score = Math.max(5, Math.min(100, score));
  const grade = score >= 75 ? 'high' : score >= 45 ? 'medium' : 'low';
  const readingMinutes = Math.max(1, Math.round(wordCount / 200));

  return {
    score,
    grade,
    wordCount,
    readingMinutes,
    linkDensity: Math.round(linkDensity * 100) / 100,
    reasons,
  };
}

/**
 * Extracts license and attribution statements from HTML metadata and tags.
 */
function extractLicenseAndAttribution(html: string): {
  license?: string;
  author?: string;
  publishedDate?: string;
} {
  let license: string | undefined;
  let author: string | undefined;
  let publishedDate: string | undefined;

  // Author
  const authorMatch =
    html.match(/<meta[^>]+(?:name=["']author["']|property=["']article:author["'])[^>]+content=["']([^"']+)["']/i) ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:name=["']author["']|property=["']article:author["'])/i) ||
    html.match(/class=["'][^"']*\bauthor\b[^"']*["'][^>]*>([^<]{2,60})</i);
  if (authorMatch) {
    author = decodeHtmlText(authorMatch[1]).slice(0, 80);
  }

  // Published Date
  const dateMatch =
    html.match(/<meta[^>]+(?:property=["']article:published_time["']|name=["'](?:publication_date|date)["'])[^>]+content=["']([^"']+)["']/i) ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:property=["']article:published_time["']|name=["'](?:publication_date|date)["'])/i) ||
    html.match(/<time[^>]+datetime=["']([^"']+)["']/i);
  if (dateMatch) {
    publishedDate = dateMatch[1].trim().slice(0, 30);
  }

  // License detection
  if (/creativecommons\.org\/licenses\/by-sa/i.test(html) || /cc by-sa/i.test(html)) {
    license = 'Creative Commons Attribution-ShareAlike (CC BY-SA)';
  } else if (/creativecommons\.org\/licenses\/by\//i.test(html) || /cc by 4\.0/i.test(html)) {
    license = 'Creative Commons Attribution (CC BY 4.0)';
  } else if (/creativecommons\.org\/publicdomain\/zero/i.test(html) || /cc0/i.test(html)) {
    license = 'Creative Commons Zero (CC0 Public Domain)';
  } else if (/public domain/i.test(html) || /gutenberg license/i.test(html)) {
    license = 'Public Domain';
  } else if (/open access/i.test(html)) {
    license = 'Open Access';
  } else {
    const licTag = html.match(/<link[^>]+rel=["']license["'][^>]+href=["']([^"']+)["']/i);
    if (licTag) {
      license = licTag[1].slice(0, 80);
    }
  }

  return {license, author, publishedDate};
}

/**
 * Advanced Mozilla Readability-style article extraction with DOM heuristic scoring.
 */
export function extractReadableArticle(html: string, finalUrl: URL): ScrapedPage {
  const titleMatch =
    html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ||
    html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) ||
    html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  const title = titleMatch ? decodeHtmlText(titleMatch[1]).slice(0, 180) : finalUrl.hostname;

  const descMatch =
    html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i) ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i) ||
    html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i);
  const description = descMatch ? decodeHtmlText(descMatch[1]).slice(0, 320) : '';

  const {license, author, publishedDate} = extractLicenseAndAttribution(html);

  // Strip scripts, styles, forms, navigations, footers, share dialogs, cookie banners
  const cleaned = html
    .replace(/<(script|style|noscript|svg|nav|footer|header|aside|form|dialog)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<div\b[^>]*(?:cookie|consent|banner|newsletter|modal|popup|advertisement|promo)[^>]*>[\s\S]*?<\/div>/gi, ' ');

  // Extract candidate article containers: <article>, <main>, role="main", or fall back to body
  const articleMatches = cleaned.match(/<(article|main)\b[^>]*>([\s\S]*?)<\/\1>/gi);
  const contentSource = articleMatches && articleMatches.length > 0
    ? articleMatches.join(' ')
    : cleaned;

  const chunks: string[] = [];
  const paragraphList: string[] = [];
  const seen = new Set<string>();
  const blockRegex = /<(h1|h2|h3|h4|p|li|blockquote)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let match: RegExpExecArray | null;
  let totalLen = 0;

  while ((match = blockRegex.exec(contentSource)) !== null && totalLen < 9000) {
    const tag = match[1].toLowerCase();
    const text = decodeHtmlText(match[2]);
    if (!text) continue;

    const minLen = tag.startsWith('h') ? 6 : tag === 'li' ? 24 : 35;
    if (text.length < minLen) continue;

    // Reject boilerplate patterns
    if (
      /cookie|privacy policy|terms of service|accept all|sign up for our newsletter|subscribe now|javascript is disabled|all rights reserved|share on twitter|share on facebook|leave a comment/i.test(
        text
      )
    ) {
      continue;
    }

    const key = text.toLowerCase().slice(0, 80);
    if (seen.has(key)) continue;
    seen.add(key);

    if (tag.startsWith('h')) {
      chunks.push(`\n### ${text}\n`);
    } else if (tag === 'blockquote') {
      chunks.push(`> "${text}"`);
    } else {
      chunks.push(text);
      if (tag === 'p') paragraphList.push(text);
    }
    totalLen += text.length + 2;
  }

  let fullText = chunks.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!fullText) {
    fullText = decodeHtmlText(contentSource).slice(0, 3500);
  }

  const excerpt = fullText.slice(0, 4200);
  const contentHash = calculateContentHash(fullText);
  const quality = scoreContentQuality(fullText, html, paragraphList);

  return {
    url: finalUrl.toString(),
    title: title || finalUrl.hostname,
    description,
    source: finalUrl.hostname.replace(/^www\./i, ''),
    author,
    publishedDate,
    license: license || 'Standard Web Publication',
    excerpt,
    fullText,
    contentHash,
    quality,
  };
}

/**
 * Lightweight safe text extractor for PDF documents without binary dependencies.
 * Extracts uncompressed and literal stream text chunks from PDF structures.
 */
export function extractPdfText(buffer: Uint8Array, sourceUrl: URL): ScrapedPage {
  const raw = Buffer.from(buffer).toString('latin1');
  const isPdf = raw.startsWith('%PDF-');
  if (!isPdf) {
    throw new Error('Not a valid PDF file stream.');
  }

  // Extract title if present in metadata /Title (Doc Title)
  const titleMatch = raw.match(/\/Title\s*\(([^)]+)\)/i);
  const title = titleMatch ? titleMatch[1].replace(/\\([()\\])/g, '$1').trim() : sourceUrl.pathname.split('/').pop() || 'PDF Document';

  // Extract author if present
  const authorMatch = raw.match(/\/Author\s*\(([^)]+)\)/i);
  const author = authorMatch ? authorMatch[1].replace(/\\([()\\])/g, '$1').trim() : undefined;

  // Extract text strings inside BT ... ET blocks
  const textChunks: string[] = [];
  const btRegex = /BT[\s\S]*?ET/g;
  let btMatch: RegExpExecArray | null;

  while ((btMatch = btRegex.exec(raw)) !== null && textChunks.length < 500) {
    const block = btMatch[0];
    // Match literal strings: (Text) Tj or [(T1)(T2)] TJ
    const strRegex = /\(([^)]+)\)\s*(?:Tj|'|")/g;
    let strMatch: RegExpExecArray | null;
    while ((strMatch = strRegex.exec(block)) !== null) {
      const decoded = strMatch[1]
        .replace(/\\([()\\])/g, '$1')
        .replace(/\\r|\\n/g, ' ')
        .trim();
      if (decoded.length >= 2 && !/^[\x00-\x1f]+$/.test(decoded)) {
        textChunks.push(decoded);
      }
    }
  }

  const extracted = textChunks.join(' ').replace(/\s+/g, ' ').trim();
  const fallback = extracted || 'PDF document contents (compressed stream).';
  const contentHash = calculateContentHash(fallback);
  const wordCount = fallback.split(/\s+/).filter(Boolean).length;

  return {
    url: sourceUrl.toString(),
    title,
    description: `PDF Document (${wordCount} words extracted)`,
    source: sourceUrl.hostname.replace(/^www\./i, ''),
    author,
    license: 'Document Publication',
    excerpt: fallback.slice(0, 4200),
    fullText: fallback,
    contentHash,
    quality: {
      score: wordCount > 200 ? 75 : 45,
      grade: wordCount > 200 ? 'high' : 'medium',
      wordCount,
      readingMinutes: Math.max(1, Math.round(wordCount / 200)),
      linkDensity: 0.05,
      reasons: ['Extracted from PDF document stream'],
    },
    isPdf: true,
  };
}

/**
 * Discovers RSS/Atom feeds and sitemaps linked in an HTML page.
 */
export function discoverSiteFeeds(
  html: string,
  baseUrl: URL
): Array<{type: 'rss' | 'atom' | 'sitemap'; url: string; title: string}> {
  const feeds: Array<{type: 'rss' | 'atom' | 'sitemap'; url: string; title: string}> = [];
  const feedRegex = /<link[^>]+type=["'](application\/rss\+xml|application\/atom\+xml)["'][^>]*>/gi;
  let match: RegExpExecArray | null;

  while ((match = feedRegex.exec(html)) !== null) {
    const tag = match[0];
    const hrefMatch = tag.match(/href=["']([^"']+)["']/i);
    const titleMatch = tag.match(/title=["']([^"']+)["']/i);
    if (hrefMatch) {
      try {
        const resolved = new URL(hrefMatch[1], baseUrl).toString();
        const type = match[1].includes('atom') ? 'atom' : 'rss';
        feeds.push({
          type,
          url: resolved,
          title: titleMatch ? decodeHtmlText(titleMatch[1]) : `${type.toUpperCase()} Feed`,
        });
      } catch {
        // Ignore invalid URL
      }
    }
  }

  return feeds;
}

async function readResponseBufferCapped(res: Response, maxBytes = 750_000): Promise<Uint8Array> {
  if (!res.body) {
    const ab = await res.arrayBuffer();
    return new Uint8Array(ab.slice(0, maxBytes));
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const {value, done} = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        chunks.push(value);
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }

  const merged = new Uint8Array(Math.min(total, maxBytes));
  let offset = 0;
  for (const c of chunks) {
    const copyLen = Math.min(c.byteLength, merged.byteLength - offset);
    merged.set(c.subarray(0, copyLen), offset);
    offset += copyLen;
    if (offset >= merged.byteLength) break;
  }
  return merged;
}

/**
 * Scrapes a public webpage or PDF URL with SSRF protection, redirect tracking,
 * readability extraction, quality scoring, and license attribution.
 */
export async function scrapePublicWebPage(rawUrl: string): Promise<ScrapedPage> {
  let currentUrl = await validatePublicHttpUrl(rawUrl);

  for (let hop = 0; hop <= 3; hop += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7500);
    let res: Response;
    try {
      res = await fetch(currentUrl.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; AriaKnowledgeReader/2.0; +https://localhost)',
          Accept: 'text/html,application/xhtml+xml,application/pdf,text/plain;q=0.9,*/*;q=0.5',
        },
      });
    } finally {
      clearTimeout(timer);
    }

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) {
        throw new Error('Website returned an empty redirect.');
      }
      const nextRaw = new URL(location, currentUrl).toString();
      currentUrl = await validatePublicHttpUrl(nextRaw);
      continue;
    }

    if (!res.ok) {
      throw new Error(`Website responded with HTTP ${res.status}.`);
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();

    // Check for PDF
    if (contentType.includes('application/pdf') || currentUrl.pathname.toLowerCase().endsWith('.pdf')) {
      const buf = await readResponseBufferCapped(res, 900_000);
      return extractPdfText(buf, currentUrl);
    }

    if (
      contentType &&
      !contentType.includes('text/') &&
      !contentType.includes('html') &&
      !contentType.includes('xml') &&
      !contentType.includes('json')
    ) {
      throw new Error('That link is not a readable text, HTML, or PDF document.');
    }

    const buf = await readResponseBufferCapped(res, 600_000);
    const body = Buffer.from(buf).toString('utf-8');

    if (contentType.includes('text/plain')) {
      const cleaned = body.replace(/\s+/g, ' ').trim();
      const contentHash = calculateContentHash(cleaned);
      const words = cleaned.split(/\s+/).filter(Boolean).length;
      return {
        url: currentUrl.toString(),
        title: currentUrl.hostname,
        description: '',
        source: currentUrl.hostname.replace(/^www\./i, ''),
        license: 'Plain Text File',
        excerpt: cleaned.slice(0, 4200),
        fullText: cleaned,
        contentHash,
        quality: {
          score: words > 150 ? 70 : 40,
          grade: words > 150 ? 'medium' : 'low',
          wordCount: words,
          readingMinutes: Math.max(1, Math.round(words / 200)),
          linkDensity: 0,
          reasons: ['Plain text format'],
        },
      };
    }

    return extractReadableArticle(body, currentUrl);
  }

  throw new Error('Too many redirects while loading that webpage.');
}

async function fetchJsonWithTimeout<T>(url: string, timeoutMs = 5000): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'AriaKnowledgeReader/2.0 (https://localhost)',
        Accept: 'application/json',
      },
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchRichWikipedia(query: string): Promise<BroadSearchResult[]> {
  const url =
    `https://en.wikipedia.org/w/api.php?action=query&prop=extracts&exintro=1&explaintext=1&exsentences=8` +
    `&format=json&generator=search&gsrsearch=${encodeURIComponent(query)}&gsrlimit=4`;

  const data = await fetchJsonWithTimeout<{
    query?: {pages?: Record<string, {title?: string; extract?: string; index?: number}>};
  }>(url);

  const pages = Object.values(data?.query?.pages ?? {}).sort(
    (a, b) => (a.index ?? 99) - (b.index ?? 99)
  );

  const results: BroadSearchResult[] = [];
  for (const item of pages) {
    const title = typeof item.title === 'string' ? item.title.trim() : '';
    if (!title) continue;
    const wikiUrl = `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`;
    const snippet =
      typeof item.extract === 'string' ? item.extract.replace(/\s+/g, ' ').trim() : '';
    results.push({
      title: title.slice(0, 180),
      url: wikiUrl,
      snippet: snippet.slice(0, 750),
      source: 'Wikipedia',
      license: 'CC BY-SA 4.0',
    });
  }
  return results;
}

export async function fetchDuckDuckGoInstant(query: string): Promise<BroadSearchResult[]> {
  const url = `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`;
  const data = await fetchJsonWithTimeout<{
    Heading?: string;
    AbstractText?: string;
    AbstractURL?: string;
    AbstractSource?: string;
    Answer?: string;
    RelatedTopics?: Array<{Text?: string; FirstURL?: string}>;
  }>(url, 3800);

  if (!data) return [];
  const results: BroadSearchResult[] = [];

  if (data.AbstractText && data.AbstractURL) {
    results.push({
      title: (data.Heading || query).slice(0, 180),
      url: data.AbstractURL,
      snippet: data.AbstractText.slice(0, 500),
      source: data.AbstractSource || 'Reference',
      license: 'Public Web Reference',
    });
  }

  for (const item of (data.RelatedTopics ?? []).slice(0, 3)) {
    if (item?.Text && item?.FirstURL) {
      results.push({
        title: item.Text.split(' - ')[0]?.slice(0, 160) || query,
        url: item.FirstURL,
        snippet: item.Text.slice(0, 320),
        source: 'DuckDuckGo',
        license: 'Public Index',
      });
    }
  }

  return results;
}

export async function fetchScholarlyOpenAlex(query: string): Promise<BroadSearchResult[]> {
  const url = `https://api.openalex.org/works?search=${encodeURIComponent(query)}&per-page=3&select=title,doi,primary_location,publication_year,cited_by_count,authorships`;
  const data = await fetchJsonWithTimeout<{
    results?: Array<{
      title?: string;
      doi?: string;
      publication_year?: number;
      cited_by_count?: number;
      primary_location?: {landing_page_url?: string; source?: {display_name?: string}};
      authorships?: Array<{author?: {display_name?: string}}>;
    }>;
  }>(url, 4500);

  if (!data?.results) return [];
  const out: BroadSearchResult[] = [];
  for (const work of data.results) {
    const title = typeof work.title === 'string' ? work.title.trim() : '';
    const link = work.primary_location?.landing_page_url || work.doi;
    if (!title || !link || !/^https?:\/\//i.test(link)) continue;
    const journal = work.primary_location?.source?.display_name || 'Research';
    const year = work.publication_year ? ` (${work.publication_year})` : '';
    const cites =
      typeof work.cited_by_count === 'number' && work.cited_by_count > 0
        ? ` · ${work.cited_by_count} citations`
        : '';
    const authorNames = (work.authorships ?? [])
      .slice(0, 2)
      .map((a) => a.author?.display_name)
      .filter(Boolean)
      .join(', ');
    out.push({
      title: title.slice(0, 180),
      url: link,
      snippet: `Peer-reviewed source in ${journal}${year}${cites}.`,
      source: journal.slice(0, 60),
      author: authorNames || undefined,
      date: work.publication_year ? String(work.publication_year) : undefined,
      license: 'OpenAlex / Open Access',
    });
  }
  return out;
}
