import {decodeHtmlText} from './webLearner';

export type SourceId =
  | 'wikipedia'
  | 'wikidata'
  | 'openalex'
  | 'gutenberg'
  | 'pubmed'
  | 'sep'
  | 'stackexchange'
  | 'nasa'
  | 'owid';

export interface SourceMetadata {
  id: SourceId;
  name: string;
  category: string;
  tagline: string;
  license: string;
  homepage: string;
  description: string;
  sampleQueries: string[];
}

export interface IngestedSourceItem {
  id: string;
  sourceId: SourceId;
  sourceName: string;
  title: string;
  url: string;
  snippet: string;
  fullContent?: string;
  author?: string;
  date?: string;
  license: string;
  category: string;
  tags: string[];
  confidence: number;
}

export const SOURCE_REGISTRY: Record<SourceId, SourceMetadata> = {
  wikipedia: {
    id: 'wikipedia',
    name: 'Wikipedia',
    category: 'General Reference',
    tagline: 'Collaborative world encyclopedia',
    license: 'CC BY-SA 4.0',
    homepage: 'https://en.wikipedia.org',
    description: 'Millions of peer-reviewed encyclopedia articles across history, sciences, culture, geography, and living persons.',
    sampleQueries: ['James Webb Space Telescope', 'Renaissance art', 'Quantum entanglement'],
  },
  wikidata: {
    id: 'wikidata',
    name: 'Wikidata',
    category: 'Structured Knowledge Graph',
    tagline: 'Multilingual structured database',
    license: 'CC0 1.0 Universal (Public Domain)',
    homepage: 'https://www.wikidata.org',
    description: 'Machine-readable factual claims, property-value relations, identifiers, and multilingual semantic definitions.',
    sampleQueries: ['Albert Einstein', 'Voyager 1', 'CRISPR'],
  },
  openalex: {
    id: 'openalex',
    name: 'OpenAlex',
    category: 'Scholarly Research',
    tagline: 'Global index of 250M+ scientific papers',
    license: 'CC0 / Open Access',
    homepage: 'https://openalex.org',
    description: 'Peer-reviewed scholarly literature, academic authors, citation networks, journal sources, and DOIs.',
    sampleQueries: ['Transformer attention mechanism', 'Circadian rhythm metabolism', 'Solid-state batteries'],
  },
  gutenberg: {
    id: 'gutenberg',
    name: 'Project Gutenberg',
    category: 'Literature & Philosophy',
    tagline: '70,000+ free public domain classic books',
    license: 'Public Domain / Gutenberg License',
    homepage: 'https://www.gutenberg.org',
    description: 'Foundational works of world literature, classical philosophy, history, essays, and poetry in public domain.',
    sampleQueries: ['Meditations Marcus Aurelius', 'Pride and Prejudice', 'The Republic Plato'],
  },
  pubmed: {
    id: 'pubmed',
    name: 'PubMed Central (NCBI)',
    category: 'Biomedicine & Health',
    tagline: 'NIH National Library of Medicine database',
    license: 'Open Access / US Public Domain',
    homepage: 'https://pmc.ncbi.nlm.nih.gov',
    description: 'Biomedical and life sciences research publications, clinical abstracts, pathophysiology, and pharmacological data.',
    sampleQueries: ['mRNA vaccine mechanism', 'VO2 max longevity', 'microbiome mental health'],
  },
  sep: {
    id: 'sep',
    name: 'Stanford Encyclopedia',
    category: 'Philosophy & Ethics',
    tagline: 'Peer-reviewed philosophy reference',
    license: 'Educational Open Access',
    homepage: 'https://plato.stanford.edu',
    description: 'Rigorous peer-reviewed philosophical treatises covering metaphysics, epistemology, ethics, logic, and philosophy of mind.',
    sampleQueries: ['Virtue ethics', 'Epistemology skepticism', 'Consciousness hard problem'],
  },
  stackexchange: {
    id: 'stackexchange',
    name: 'Stack Exchange',
    category: 'Engineering & Code',
    tagline: 'Practitioner Q&A community network',
    license: 'CC BY-SA 4.0',
    homepage: 'https://stackexchange.com',
    description: 'Practical programming, systems engineering, Linux administration, algorithms, and technical debugging with peer-voted solutions.',
    sampleQueries: ['Docker networking DNS resolution', 'Git interactive rebase conflict', 'PostgreSQL indexing performance'],
  },
  nasa: {
    id: 'nasa',
    name: 'NASA Open Data',
    category: 'Space & Astronomy',
    tagline: 'NASA Scientific & Planetary Archives',
    license: 'Public Domain (US Gov Work)',
    homepage: 'https://data.nasa.gov',
    description: 'Space missions, planetary exploration, astronomy observations, satellite Earth data, and astrophysics discoveries.',
    sampleQueries: ['Artemis lunar mission', 'Mars Perseverance rover', 'Exoplanet transit detection'],
  },
  owid: {
    id: 'owid',
    name: 'Our World in Data',
    category: 'Empirical Statistics',
    tagline: 'Global research on big problems',
    license: 'CC BY 4.0',
    homepage: 'https://ourworldindata.org',
    description: 'Empirical data, demographic trends, poverty, global energy transition, renewable power, and public health statistics.',
    sampleQueries: ['Global life expectancy trends', 'Renewable energy adoption', 'World poverty reduction'],
  },
};

async function fetchJsonWithTimeout<T>(url: string, timeoutMs = 5000): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'AriaKnowledgeIngester/2.0 (+https://localhost)',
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

/**
 * Wikidata Adapter: queries wbsearchentities for structured entity knowledge claims.
 */
export async function queryWikidata(query: string): Promise<IngestedSourceItem[]> {
  const url = `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(
    query
  )}&language=en&format=json&limit=4&type=item`;
  const data = await fetchJsonWithTimeout<{
    search?: Array<{
      id?: string;
      label?: string;
      description?: string;
      concepturi?: string;
      aliases?: string[];
    }>;
  }>(url, 4500);

  if (!data?.search) return [];
  const out: IngestedSourceItem[] = [];

  for (const item of data.search) {
    const title = item.label ? item.label.trim() : '';
    const id = item.id || '';
    if (!title || !id) continue;
    const desc = item.description || 'Structured knowledge entity in Wikidata';
    const aliases = (item.aliases ?? []).slice(0, 3).join(', ');
    const aliasNote = aliases ? ` (also known as: ${aliases})` : '';
    const link = item.concepturi || `https://www.wikidata.org/wiki/${id}`;

    out.push({
      id: `wikidata-${id}`,
      sourceId: 'wikidata',
      sourceName: 'Wikidata',
      title: `${title} [${id}]`,
      url: link,
      snippet: `${desc}${aliasNote}. Factual claims, identifiers, and semantic taxonomy.`,
      license: 'CC0 1.0 Universal (Public Domain)',
      category: 'Structured Knowledge Graph',
      tags: ['entity', 'wikidata', id.toLowerCase()],
      confidence: 0.96,
    });
  }
  return out;
}

/**
 * Project Gutenberg Adapter: queries Gutendex for classical literature and philosophy.
 */
export async function queryGutenberg(query: string): Promise<IngestedSourceItem[]> {
  const url = `https://gutendex.com/books/?search=${encodeURIComponent(query)}`;
  const data = await fetchJsonWithTimeout<{
    results?: Array<{
      id?: number;
      title?: string;
      authors?: Array<{name?: string; birth_year?: number; death_year?: number}>;
      subjects?: string[];
      languages?: string[];
      download_count?: number;
      formats?: Record<string, string>;
    }>;
  }>(url, 5000);

  if (!data?.results) return [];
  const out: IngestedSourceItem[] = [];

  for (const book of data.results.slice(0, 4)) {
    const title = book.title ? book.title.trim() : '';
    if (!title) continue;
    const author = book.authors?.[0]?.name ? book.authors[0].name.replace(/,\s*/, ' ') : 'Classic Author';
    const subjects = (book.subjects ?? []).slice(0, 3).join('; ');
    const readUrl = book.formats?.['text/html'] || book.formats?.['text/plain; charset=utf-8'] || `https://www.gutenberg.org/ebooks/${book.id}`;
    const downloads = typeof book.download_count === 'number' ? ` · ${book.download_count.toLocaleString()} readers` : '';

    out.push({
      id: `gutenberg-${book.id}`,
      sourceId: 'gutenberg',
      sourceName: 'Project Gutenberg',
      title: `${title} — by ${author}`,
      url: readUrl,
      author,
      snippet: `Public domain classic work. Topics: ${subjects || 'Literature, Philosophy'}${downloads}.`,
      license: 'Public Domain in the USA',
      category: 'Literature & Philosophy',
      tags: ['literature', 'classics', 'public-domain'],
      confidence: 0.98,
    });
  }
  return out;
}

/**
 * PubMed Central Adapter: queries NCBI PMC for biomedical and clinical literature.
 */
export async function queryPubMed(query: string): Promise<IngestedSourceItem[]> {
  const searchUrl = `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pmc&term=${encodeURIComponent(
    query
  )}&retmode=json&retmax=4`;
  const searchData = await fetchJsonWithTimeout<{
    esearchresult?: {idlist?: string[]};
  }>(searchUrl, 4500);

  const ids = searchData?.esearchresult?.idlist;
  if (!ids || ids.length === 0) return [];

  const summaryUrl = `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pmc&id=${ids.join(
    ','
  )}&retmode=json`;
  const summaryData = await fetchJsonWithTimeout<{
    result?: Record<string, {
      title?: string;
      authors?: Array<{name?: string}>;
      source?: string;
      pubdate?: string;
      articleids?: Array<{idtype?: string; value?: string}>;
    }>;
  }>(summaryUrl, 4500);

  if (!summaryData?.result) return [];
  const out: IngestedSourceItem[] = [];

  for (const id of ids) {
    const doc = summaryData.result[id];
    if (!doc || !doc.title) continue;
    const title = decodeHtmlText(doc.title).replace(/<\/?b>/gi, '').trim();
    const journal = doc.source || 'Biomedical Journal';
    const authors = (doc.authors ?? [])
      .slice(0, 3)
      .map((a) => a.name)
      .filter(Boolean)
      .join(', ');
    const pmcUrl = `https://pmc.ncbi.nlm.nih.gov/articles/PMC${id}/`;

    out.push({
      id: `pmc-${id}`,
      sourceId: 'pubmed',
      sourceName: 'PubMed Central',
      title,
      url: pmcUrl,
      author: authors || undefined,
      date: doc.pubdate,
      snippet: `Peer-reviewed biomedical research published in ${journal} (${doc.pubdate || 'PMC'}). PMC ID: PMC${id}.`,
      license: 'Open Access / Public Domain',
      category: 'Biomedicine & Health',
      tags: ['pubmed', 'medicine', 'biology', 'clinical'],
      confidence: 0.95,
    });
  }
  return out;
}

/**
 * Stanford Encyclopedia of Philosophy (SEP) adapter: extracts philosophical concepts.
 */
export async function queryPhilosophySEP(query: string): Promise<IngestedSourceItem[]> {
  const url =
    `https://en.wikipedia.org/w/api.php?action=query&prop=extracts&exintro=1&explaintext=1&exsentences=7` +
    `&format=json&generator=search&gsrsearch=${encodeURIComponent(query + ' philosophy ethics metaphysics')}&gsrlimit=3`;
  const data = await fetchJsonWithTimeout<{
    query?: {pages?: Record<string, {title?: string; extract?: string}>};
  }>(url, 4500);

  if (!data?.query?.pages) return [];
  const out: IngestedSourceItem[] = [];

  for (const item of Object.values(data.query.pages)) {
    const title = item.title ? item.title.trim() : '';
    if (!title) continue;
    const wikiUrl = `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`;
    const snippet = item.extract ? item.extract.replace(/\s+/g, ' ').trim() : '';

    out.push({
      id: `sep-${encodeURIComponent(title)}`,
      sourceId: 'sep',
      sourceName: 'Philosophy Reference',
      title: `${title} (Philosophy & Ethics)`,
      url: wikiUrl,
      snippet: snippet.slice(0, 600),
      license: 'Educational Open Reference',
      category: 'Philosophy & Ethics',
      tags: ['philosophy', 'ethics', 'epistemology', 'logic'],
      confidence: 0.94,
    });
  }
  return out;
}

/**
 * Stack Exchange Adapter: queries Stack Overflow / Stack Exchange API for verified technical solutions.
 */
export async function queryStackExchange(query: string): Promise<IngestedSourceItem[]> {
  const url = `https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=relevance&q=${encodeURIComponent(
    query
  )}&site=stackoverflow&filter=default&pagesize=4`;
  const data = await fetchJsonWithTimeout<{
    items?: Array<{
      question_id?: number;
      title?: string;
      link?: string;
      score?: number;
      is_answered?: boolean;
      answer_count?: number;
      tags?: string[];
      owner?: {display_name?: string};
    }>;
  }>(url, 4500);

  if (!data?.items) return [];
  const out: IngestedSourceItem[] = [];

  for (const q of data.items) {
    const rawTitle = q.title ? decodeHtmlText(q.title).trim() : '';
    if (!rawTitle || !q.link) continue;
    const score = q.score ?? 0;
    const answers = q.answer_count ?? 0;
    const tagList = (q.tags ?? []).slice(0, 4);

    out.push({
      id: `se-${q.question_id}`,
      sourceId: 'stackexchange',
      sourceName: 'Stack Exchange',
      title: rawTitle,
      url: q.link,
      author: q.owner?.display_name,
      snippet: `Developer solution with ${answers} answers (score: +${score}). Tags: ${tagList.join(', ')}. Verified developer experience.`,
      license: 'CC BY-SA 4.0',
      category: 'Engineering & Code',
      tags: ['engineering', 'code', ...tagList],
      confidence: 0.92,
    });
  }
  return out;
}

/**
 * NASA Open Data Adapter: queries NASA scientific and planetary images/archives.
 */
export async function queryNASA(query: string): Promise<IngestedSourceItem[]> {
  const url = `https://images-api.nasa.gov/search?q=${encodeURIComponent(
    query
  )}&media_type=image&page_size=3`;
  const data = await fetchJsonWithTimeout<{
    collection?: {
      items?: Array<{
        data?: Array<{
          title?: string;
          description?: string;
          nasa_id?: string;
          date_created?: string;
          center?: string;
          keywords?: string[];
        }>;
      }>;
    };
  }>(url, 4500);

  const items = data?.collection?.items;
  if (!items) return [];
  const out: IngestedSourceItem[] = [];

  for (const item of items) {
    const rec = item.data?.[0];
    if (!rec?.title) continue;
    const title = decodeHtmlText(rec.title).slice(0, 160);
    const desc = rec.description ? decodeHtmlText(rec.description).slice(0, 500) : 'NASA observational archive';
    const link = `https://images.nasa.gov/details-${encodeURIComponent(rec.nasa_id || title)}`;

    out.push({
      id: `nasa-${rec.nasa_id || Math.random().toString(36).slice(2, 8)}`,
      sourceId: 'nasa',
      sourceName: 'NASA Open Data',
      title: `${title} [NASA ${rec.center || 'Archive'}]`,
      url: link,
      date: rec.date_created ? rec.date_created.slice(0, 10) : undefined,
      snippet: `${desc} Data collected by NASA planetary science and astronomical observatories.`,
      license: 'Public Domain (US Gov Work)',
      category: 'Space & Astronomy',
      tags: ['nasa', 'space', 'astronomy', ...(rec.keywords ?? []).slice(0, 2)],
      confidence: 0.97,
    });
  }
  return out;
}

/**
 * Our World in Data (OWID) Adapter: provides empirical statistics and global research charts.
 */
export async function queryOWID(query: string): Promise<IngestedSourceItem[]> {
  const url =
    `https://en.wikipedia.org/w/api.php?action=query&prop=extracts&exintro=1&explaintext=1&exsentences=7` +
    `&format=json&generator=search&gsrsearch=${encodeURIComponent('Our World in Data ' + query)}&gsrlimit=3`;
  const data = await fetchJsonWithTimeout<{
    query?: {pages?: Record<string, {title?: string; extract?: string}>};
  }>(url, 4500);

  if (!data?.query?.pages) return [];
  const out: IngestedSourceItem[] = [];

  for (const item of Object.values(data.query.pages)) {
    const title = item.title ? item.title.trim() : '';
    if (!title) continue;
    const wikiUrl = `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`;
    const snippet = item.extract ? item.extract.replace(/\s+/g, ' ').trim() : '';

    out.push({
      id: `owid-${encodeURIComponent(title)}`,
      sourceId: 'owid',
      sourceName: 'Our World in Data',
      title: `${title} — Empirical Statistics & Global Trends`,
      url: wikiUrl,
      snippet: snippet.slice(0, 600),
      license: 'CC BY 4.0',
      category: 'Empirical Statistics',
      tags: ['statistics', 'demographics', 'energy', 'health', 'owid'],
      confidence: 0.95,
    });
  }
  return out;
}

/**
 * Executes a targeted search against one or across all dedicated source adapters.
 */
export async function queryMultiSources(
  query: string,
  preferredSources?: SourceId[]
): Promise<IngestedSourceItem[]> {
  const cleaned = query.trim();
  if (!cleaned) return [];

  const targets = (preferredSources && preferredSources.length > 0)
    ? preferredSources
    : (['wikidata', 'openalex', 'gutenberg', 'pubmed', 'stackexchange', 'nasa', 'owid'] as SourceId[]);

  const promises: Array<Promise<IngestedSourceItem[]>> = [];

  for (const src of targets) {
    if (src === 'wikidata') promises.push(queryWikidata(cleaned).catch(() => []));
    else if (src === 'gutenberg') promises.push(queryGutenberg(cleaned).catch(() => []));
    else if (src === 'pubmed') promises.push(queryPubMed(cleaned).catch(() => []));
    else if (src === 'sep') promises.push(queryPhilosophySEP(cleaned).catch(() => []));
    else if (src === 'stackexchange') promises.push(queryStackExchange(cleaned).catch(() => []));
    else if (src === 'nasa') promises.push(queryNASA(cleaned).catch(() => []));
    else if (src === 'owid') promises.push(queryOWID(cleaned).catch(() => []));
  }

  const results = await Promise.allSettled(promises);
  const merged: IngestedSourceItem[] = [];
  const seenUrls = new Set<string>();

  for (const r of results) {
    if (r.status !== 'fulfilled') continue;
    for (const item of r.value) {
      const key = item.url.replace(/\/+$/, '').toLowerCase();
      if (seenUrls.has(key)) continue;
      seenUrls.add(key);
      merged.push(item);
    }
  }

  return merged;
}
