import { Readability } from "@mozilla/readability";
import type {
  AdapterContext,
  WebFetchRequest,
  WebFetchResult,
  WebProvider,
  WebSearchHit,
  WebSearchRequest,
} from "@g-bot/adapter-kit";
import { WebProviderBusyError } from "@g-bot/adapter-kit";
import { decodeHtmlEntities } from "@g-bot/contracts";
import { productPhotoUrl } from "@g-bot/core";
import { isToolImage } from "../../../media/tool-result-image.js";
import {
  clampMaxChars,
  clampMaxResults,
  clampOffset,
  pageWindow,
} from "../../../web/web-limits.js";
import type { ResolveHostname } from "../../../web/web-ssrf.js";
import { decodeWebText, fetchSafeWebBytes, fetchSafeWebText } from "../../../web/web-ssrf.js";

export {
  clampMaxChars,
  clampMaxResults,
  DEFAULT_WEB_FETCH_MAX_CHARS,
  DEFAULT_WEB_SEARCH_MAX_RESULTS,
  MAX_WEB_FETCH_MAX_CHARS,
  MAX_WEB_SEARCH_RESULTS,
  MIN_WEB_FETCH_MAX_CHARS,
} from "../../../web/web-limits.js";

const DEFAULT_SEARCH_ENDPOINT = "https://html.duckduckgo.com/html/";
const SEARCH_UNAVAILABLE = "The web search service is unavailable. Try again later.";

export type KeylessHtmlSearchBackend = {
  id: string;
  endpoint: string;
  parse(body: string, maxResults: number): WebSearchHit[] | Promise<WebSearchHit[]>;
  /** Build the request URL for a query; defaults to adding `?q=`. */
  buildUrl?(query: string): string;
};

export type KeylessHttpWebOptions = {
  fetch?: typeof globalThis.fetch;
  resolveHostname?: ResolveHostname;
  /** A single backend, used alone. */
  searchBackend?: KeylessHtmlSearchBackend;
  /** Backends tried in order until one returns results. */
  searchBackends?: KeylessHtmlSearchBackend[];
  /** Self-hosted SearXNG base URL; defaults to `WEB_SEARXNG_URL`. */
  searxngUrl?: string;
  searchTimeoutMs?: number;
  fetchTimeoutMs?: number;
  maxBufferBytes?: number;
  userAgent?: string;
};

/** HTML search backend using DuckDuckGo’s public HTML form. One keyless option, not the interface. */
export const duckDuckGoHtmlSearchBackend: KeylessHtmlSearchBackend = {
  id: "duckduckgo-html",
  endpoint: DEFAULT_SEARCH_ENDPOINT,
  parse: parseDuckDuckGoResults,
};

/** Data and code. Read as a web page it would lose indentation, empty columns and `<...>`. */
const AS_WRITTEN_TYPES = new Set([
  "text/plain",
  "text/markdown",
  "text/csv",
  "text/tab-separated-values",
  "text/css",
  "text/javascript",
  "text/typescript",
  "text/yaml",
  "application/json",
  "application/x-ndjson",
  "application/javascript",
  "application/x-javascript",
  "application/typescript",
  "application/yaml",
  "application/x-yaml",
  "application/toml",
  "application/sql",
  "application/x-sh",
]);
/** Source code goes by names like `text/x-python`; servers use `text/x-server-parsed-html` for pages. */
const AS_WRITTEN_NAMES = /^text\/x-(?!.*html)|\+(?:json|yaml)$/;

/** Every PDF starts with `%PDF-`, whatever type the server labels it. */
function isPdf(body: Uint8Array): boolean {
  return new TextDecoder().decode(body.subarray(0, 5)) === "%PDF-";
}
/**
 * MediaWiki full-text search. Answers without a key and permits programmatic use with an
 * identifying user agent, but only covers that wiki's articles.
 */
export function mediaWikiSearchBackend(options: {
  id: string;
  api: string;
  wiki: string;
}): KeylessHtmlSearchBackend {
  const linkBase = options.wiki.endsWith("/") ? options.wiki : `${options.wiki}/`;
  return {
    id: options.id,
    endpoint: options.api,
    buildUrl(query) {
      const url = new URL(options.api);
      url.searchParams.set("action", "query");
      url.searchParams.set("list", "search");
      url.searchParams.set("format", "json");
      url.searchParams.set("formatversion", "2");
      url.searchParams.set("srprop", "snippet");
      url.searchParams.set("srlimit", "10");
      url.searchParams.set("srsearch", query);
      return url.href;
    },
    parse: (body, maxResults) =>
      parseMediaWikiResults(body, maxResults, `${linkBase}wiki/`),
  };
}

/** Wikipedia (English) as a keyless, licensed source. */
export const wikipediaSearchBackend = mediaWikiSearchBackend({
  id: "wikipedia-search",
  api: "https://en.wikipedia.org/w/api.php",
  wiki: "https://en.wikipedia.org",
});

/** Wiby’s public JSON search for small independent sites. */
export const wibySearchBackend: KeylessHtmlSearchBackend = {
  id: "wiby",
  endpoint: "https://wiby.me/json/",
  buildUrl(query) {
    const url = new URL("https://wiby.me/json/");
    url.searchParams.set("q", query);
    return url.href;
  },
  parse: parseWibyResults,
};

/** DuckDuckGo Instant Answer topics: an encyclopedia-style fallback, not a full SERP. */
export const duckDuckGoInstantAnswerBackend: KeylessHtmlSearchBackend = {
  id: "duckduckgo-instant-answer",
  endpoint: "https://api.duckduckgo.com/",
  buildUrl(query) {
    const url = new URL("https://api.duckduckgo.com/");
    url.searchParams.set("q", query);
    url.searchParams.set("format", "json");
    url.searchParams.set("no_html", "1");
    url.searchParams.set("skip_disambig", "1");
    return url.href;
  },
  parse: parseDuckDuckGoInstantAnswer,
};

/**
 * A self-hosted SearXNG instance, which returns JSON at `/search` and needs no key.
 * Operators opt in by setting `WEB_SEARXNG_URL`; nothing is sent there otherwise.
 */
export function searxngSearchBackend(baseUrl: string): KeylessHtmlSearchBackend {
  const root = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  const endpoint = new URL("search", root).href;
  return {
    id: "searxng",
    endpoint,
    buildUrl(query) {
      const url = new URL(endpoint);
      url.searchParams.set("q", query);
      url.searchParams.set("format", "json");
      url.searchParams.set("categories", "general");
      return url.href;
    },
    parse: parseSearxngResults,
  };
}

/**
 * The configured SearXNG base URL, or undefined when none is set or it is not http(s).
 * `WEB_SEARXNG_URL` is the only setting: an instance is a deployment choice, not a
 * default this package can pick for the operator.
 */
export function resolveSearxngUrl(source: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = source.WEB_SEARXNG_URL?.trim();
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

/**
 * Default order: the widest general index first, then licensed and small-web sources that
 * keep search working when the first one serves a bot challenge.
 */
export const defaultKeylessSearchBackends: KeylessHtmlSearchBackend[] = [
  duckDuckGoHtmlSearchBackend,
  wikipediaSearchBackend,
  wibySearchBackend,
  duckDuckGoInstantAnswerBackend,
];

/**
 * Markers of a bot-challenge page served with a 2xx status. A challenge looks exactly like
 * "no results" unless the body is checked, so callers must not report it as an empty search.
 */
const CHALLENGE_MARKERS: readonly RegExp[] = [
  /duckduckgo\.com\/anomaly\.js/i,
  /id=["']?img-form["']?/i,
  /cf-chl-|_cf_chl_opt|challenge-platform/i,
  /<title>\s*just a moment\.\.\./i,
  /verifying your browser/i,
  /unusual traffic/i,
  /enable javascript and cookies to continue/i,
];

/** Whether a body looks like a bot challenge rather than a result page. */
export function isSearchChallenge(body: string): boolean {
  const sample = body.slice(0, 200_000);
  return CHALLENGE_MARKERS.some((marker) => marker.test(sample));

}

/** No API key, no sandbox, no JS execution. */
export class KeylessHttpWebProvider implements WebProvider {
  private readonly fetchImpl?: typeof globalThis.fetch;
  private readonly resolveHostname?: ResolveHostname;
  private readonly searchBackends: KeylessHtmlSearchBackend[];
  private readonly searchTimeoutMs: number;
  private readonly fetchTimeoutMs: number;
  private readonly maxBufferBytes: number;
  private readonly userAgent: string;

  constructor(options: KeylessHttpWebOptions = {}) {
    this.fetchImpl = options.fetch;
    this.resolveHostname = options.resolveHostname;
    const configured = options.searchBackend
      ? [options.searchBackend]
      : options.searchBackends;
    if (configured) {
      // An explicit list is the caller's complete choice; nothing is added to it.
      this.searchBackends = configured;
    } else {
      const searxng = options.searxngUrl ?? resolveSearxngUrl();
      // A configured instance is the operator's own index, so it is asked first.
      this.searchBackends = searxng
        ? [searxngSearchBackend(searxng), ...defaultKeylessSearchBackends]
        : defaultKeylessSearchBackends;
    }
    this.searchTimeoutMs = options.searchTimeoutMs ?? 15_000;
    this.fetchTimeoutMs = options.fetchTimeoutMs ?? 15_000;
    this.maxBufferBytes = options.maxBufferBytes ?? 5 * 1024 * 1024;
    this.userAgent =
      options.userAgent ?? "GBot/0.1 (+https://github.com/elie222/gbot; web tools)";
  }

  describe() {
    return {
      id: "keyless-http",
      contractVersion: "1",
      adapterVersion: "0.1.0",
      capabilities: {
        search: true,
        fetch: true,
        keyless: true,
        native: false,
        readability: true,
      },
    };
  }

  async search(request: WebSearchRequest, context: AdapterContext): Promise<WebSearchHit[]> {
    const query = request.query.trim();
    if (!query) throw new Error("query is required");
    const maxResults = clampMaxResults(request.maxResults);
    const signal = request.signal ?? context.signal;
    const failures: string[] = [];
    let allBusy = true;

    for (const backend of this.searchBackends) {
      const requestUrl = backend.buildUrl
        ? backend.buildUrl(query)
        : withQuery(backend.endpoint, query);
      try {
        const { body, status } = await fetchSafeWebText(requestUrl, {
          fetch: this.fetchImpl,
          resolveHostname: this.resolveHostname,
          timeoutMs: this.searchTimeoutMs,
          maxBytes: 1024 * 1024,
          userAgent: this.userAgent,
          signal,
        });
        if (status !== 200) {
          if (isSearchChallenge(body)) {
            failures.push(`${backend.id}: blocked by a bot challenge`);
          } else {
            failures.push(`${backend.id}: HTTP ${status}`);
          }
          continue;
        }
        let hits: WebSearchHit[] = [];
        let parseError: unknown;
        try {
          hits = await backend.parse(body, maxResults);
        } catch (error) {
          parseError = error;
        }
        if (hits.length > 0) return hits;
        // A challenge page has no results to parse, so it is checked before a parse
        // failure is reported: "blocked" is the actionable cause, not the parser.
        if (isSearchChallenge(body)) {
          failures.push(`${backend.id}: blocked by a bot challenge`);
        } else if (parseError) {
          allBusy = false;
          failures.push(
            `${backend.id}: ${parseError instanceof Error ? parseError.message : String(parseError)}`,
          );
        } else {
          // A source answered with a genuine empty results page: the query has no results.
          return [];
        }
      } catch (error) {
        // Cancellation is the caller's own signal; never fall through to another backend.
        if (signal.aborted) throw error;
        failures.push(
          `${backend.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    const message = `No web search source returned results (${failures.join("; ")})`;
    throw allBusy ? new WebProviderBusyError(message) : new Error(message);
  }

  async fetch(request: WebFetchRequest, context: AdapterContext): Promise<WebFetchResult> {
    const maxChars = clampMaxChars(request.maxChars);
    const offset = clampOffset(request.offset);
    const response = await fetchSafeWebBytes(request.url, {
      fetch: this.fetchImpl,
      resolveHostname: this.resolveHostname,
      timeoutMs: this.fetchTimeoutMs,
      maxBytes: this.maxBufferBytes,
      userAgent: this.userAgent,
      signal: request.signal ?? context.signal,
    });
    const { url, contentType } = response;
    // The bytes decide, not the label: servers often send pictures as octet-stream.
    if (isToolImage(response.body))
      return { url, title: "", text: "", truncated: false, image: response.body };
    const mediaType = contentType?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
    if (mediaType.startsWith("image/") && mediaType !== "image/svg+xml")
      throw new Error(`${url} is an image in a format that cannot be read (${mediaType}).`);
    if (isPdf(response.body)) throw new Error(`${url} is a PDF, which cannot be read as text.`);
    const body = decodeWebText(response.body, contentType);
    if (!body.trim()) throw new Error(`Failed to fetch content from ${url}`);
    const feed = /[/+]xml$/.test(mediaType) ? await readFeed(body) : undefined;
    // Other XML is data, but XHTML is a page, and SVG is read as one for the words it draws.
    const asWritten =
      AS_WRITTEN_TYPES.has(mediaType) ||
      AS_WRITTEN_NAMES.test(mediaType) ||
      /^(?:application|text)\/xml$/.test(mediaType);
    const extracted =
      feed ??
      (asWritten ? { title: "Untitled", text: body } : await extractReadableText(body, url));
    return {
      url,
      ...extracted,
      ...pageWindow(extracted.text.slice(offset), maxChars, offset),
    };
  }
}

export async function parseDuckDuckGoResults(
  html: string,
  maxResults: number,
): Promise<WebSearchHit[]> {
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM(html, { url: DEFAULT_SEARCH_ENDPOINT });
  const document = dom.window.document;
  const results: WebSearchHit[] = [];

  for (const node of Array.from(document.querySelectorAll(".result:not(.result--ad)"))) {
    const link = node.querySelector("a.result__a");
    if (!link) continue;
    const title = normalizeWhitespace(link.textContent ?? "");
    let url: string;
    try {
      url = unwrapDuckDuckGoUrl(link.getAttribute("href") ?? "");
      const parsed = new URL(url);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
      url = parsed.href;
    } catch {
      continue;
    }
    const snippet = normalizeWhitespace(node.querySelector(".result__snippet")?.textContent ?? "");
    if (title && url) results.push({ title, url, snippet });
    if (results.length >= maxResults) break;
  }
  if (
    results.length === 0 &&
    document.querySelector('form#challenge-form, form[action*="/anomaly.js"]')
  ) {
    throw new WebProviderBusyError(SEARCH_UNAVAILABLE);
  }
  return results;
}

/** MediaWiki search JSON (`action=query&list=search`) into hits. */
export function parseMediaWikiResults(
  body: string,
  maxResults: number,
  linkBase = "https://en.wikipedia.org/wiki/",
): WebSearchHit[] {
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return [];
  }
  const search = (payload as { query?: { search?: unknown } } | null)?.query?.search;
  if (!Array.isArray(search)) return [];
  const hits: WebSearchHit[] = [];
  for (const entry of search) {
    if (!entry || typeof entry !== "object") continue;
    const page = entry as { title?: unknown; snippet?: unknown };
    const title = normalizeWhitespace(String(page.title ?? ""));
    if (!title) continue;
    let url: string;
    try {
      url = new URL(encodeURIComponent(title.replace(/ /g, "_")), linkBase).href;
    } catch {
      continue;
    }
    const snippet = normalizeWhitespace(decodeHtmlEntities(stripTags(String(page.snippet ?? ""))));
    hits.push({ title, url, snippet });
    if (hits.length >= maxResults) break;
  }
  return hits;
}

/** Wiby JSON (`[{URL, Title, Snippet}]`) into hits. */
export function parseWibyResults(body: string, maxResults: number): WebSearchHit[] {
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return [];
  }
  if (!Array.isArray(payload)) return [];
  const hits: WebSearchHit[] = [];
  for (const entry of payload) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as { URL?: unknown; Title?: unknown; Snippet?: unknown };
    const title = normalizeWhitespace(decodeHtmlEntities(String(row.Title ?? "")));
    let url: string;
    try {
      const parsed = new URL(String(row.URL ?? ""));
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
      url = parsed.href;
    } catch {
      continue;
    }
    if (!title) continue;
    const snippet = normalizeWhitespace(decodeHtmlEntities(String(row.Snippet ?? "")));
    hits.push({ title, url, snippet });
    if (hits.length >= maxResults) break;
  }
  return hits;
}

/** SearXNG `/search?format=json` (`{results:[{url,title,content}]}`) into hits. */
export function parseSearxngResults(body: string, maxResults: number): WebSearchHit[] {
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return [];
  }
  const results = (payload as { results?: unknown } | null)?.results;
  if (!Array.isArray(results)) return [];
  const hits: WebSearchHit[] = [];
  for (const entry of results) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as { url?: unknown; title?: unknown; content?: unknown; pretty_url?: unknown };
    const title = normalizeWhitespace(String(row.title ?? ""));
    let url: string;
    try {
      const parsed = new URL(String(row.url ?? row.pretty_url ?? ""));
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
      url = parsed.href;
    } catch {
      continue;
    }
    if (!title) continue;
    hits.push({ title, url, snippet: normalizeWhitespace(String(row.content ?? "")) });
    if (hits.length >= maxResults) break;
  }
  return hits;
}

/**
 * DuckDuckGo Instant Answer JSON into hits. Related topics are nested one level deep and
 * only some carry a URL, so the walk is deliberately shallow.
 */
export function parseDuckDuckGoInstantAnswer(body: string, maxResults: number): WebSearchHit[] {
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return [];
  }
  if (!payload || typeof payload !== "object") return [];
  const root = payload as {
    Abstract?: unknown;
    AbstractURL?: unknown;
    RelatedTopics?: unknown;
  };
  const hits: WebSearchHit[] = [];
  const add = (text: unknown, rawUrl: unknown) => {
    const url = String(rawUrl ?? "");
    if (!/^https?:\/\//i.test(url)) return;
    const label = normalizeWhitespace(String(text ?? ""));
    if (!label) return;
    const [title, ...rest] = label.split(" - ");
    hits.push({
      title: normalizeWhitespace(title ?? ""),
      url,
      snippet: normalizeWhitespace(rest.join(" - ")) || label,
    });
  };

  add(root.Abstract, root.AbstractURL);
  if (Array.isArray(root.RelatedTopics)) {
    for (const topic of root.RelatedTopics) {
      if (hits.length >= maxResults) break;
      if (!topic || typeof topic !== "object") continue;
      const entry = topic as { Text?: unknown; FirstURL?: unknown; Topics?: unknown };
      if (Array.isArray(entry.Topics)) {
        for (const nested of entry.Topics) {
          if (hits.length >= maxResults) break;
          if (!nested || typeof nested !== "object") continue;
          const inner = nested as { Text?: unknown; FirstURL?: unknown };
          add(inner.Text, inner.FirstURL);
        }
        continue;
      }
      add(entry.Text, entry.FirstURL);
    }
  }
  return hits.slice(0, maxResults);
}

/** Add `q` to an endpoint that has no query of its own. */
function withQuery(endpoint: string, query: string): string {
  const url = new URL(endpoint);
  url.searchParams.set("q", query);
  return url.href;
}

function unwrapDuckDuckGoUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl, DEFAULT_SEARCH_ENDPOINT);
    const target = parsed.searchParams.get("uddg");
    if (target) return target;
    return parsed.href;
  } catch {
    return rawUrl;
  }
}

// Readability runs synchronously and slows sharply on element-heavy pages (tens of seconds past
// tens of thousands of elements), freezing the server. Bigger pages take the linear fallback.
const MAX_READABILITY_ELEMENTS = 10_000;

export async function extractReadableText(
  html: string,
  url: string,
): Promise<Pick<WebFetchResult, "title" | "text" | "previewImageUrl">> {
  const { JSDOM } = await import("jsdom");
  try {
    const { document } = new JSDOM(html, { url }).window;
    // Readability removes the page metadata, including the listing's preview photo.
    const image = document.head
      .querySelector('meta[property="og:image"]')
      ?.getAttribute("content")
      ?.trim();
    const preview = image && URL.canParse(image, url) && productPhotoUrl(new URL(image, url).href);
    const article = new Readability(document, {
      maxElemsToParse: MAX_READABILITY_ELEMENTS,
      serializer: (node) => node as Element,
    }).parse();
    const page =
      article?.content && article.textContent
        ? { title: article.title?.trim() || "Untitled", text: articleText(article.content) }
        : stripHtmlFallback(html);
    return preview && preview.length <= 2_048 ? { ...page, previewImageUrl: preview } : page;
  } catch {
    return stripHtmlFallback(html);
  }
}

const XHTML = "http://www.w3.org/1999/xhtml";
const FEED_ROOTS = new Set(["rss", "feed", "RDF"]);
/** RSS fields that hold HTML. Atom names the format in an attribute, plain text when it is absent. */
const RSS_HTML_FIELDS = new Set(["description", "encoded"]);

/**
 * An RSS or Atom feed with each field on its own line, or undefined for other XML. As a web page
 * it would lose its CDATA text, which HTML takes for comments, and all but one long entry. Each
 * field is read alone, so broken HTML in one cannot swallow the next.
 */
async function readFeed(xml: string): Promise<{ title: string; text: string } | undefined> {
  // An entity defined by the document can expand far past the download limit.
  if (xml.includes("<!ENTITY")) return undefined;
  const { JSDOM } = await import("jsdom");
  let feed: Element;
  try {
    feed = new JSDOM(xml.trimStart(), { contentType: "text/xml" }).window.document.documentElement;
  } catch {
    // Not well-formed XML.
    return undefined;
  }
  if (!FEED_ROOTS.has(feed.localName)) return undefined;
  const isAtom = feed.localName === "feed";
  const { document } = new JSDOM("").window;
  const htmlText = (html: Element) => {
    for (const element of html.querySelectorAll("script, style")) element.remove();
    return articleText(html);
  };
  // The limit a page has, here shared by all fields. Past it a field only loses its tags.
  let elementsLeft = MAX_READABILITY_ELEMENTS;
  const fieldText = (field: Element) => {
    const value = field.textContent?.trim();
    if (!value) return field.localName === "link" ? field.getAttribute("href") : null;
    if (field.firstElementChild) {
      elementsLeft -= field.querySelectorAll("*").length;
      return elementsLeft < 0 ? normalizeWhitespace(value) : htmlText(field);
    }
    const type = field.getAttribute("type");
    const isHtml = type
      ? /^(text\/)?html$/i.test(type)
      : !isAtom && RSS_HTML_FIELDS.has(field.localName);
    // RSS says nothing about entities in plain text, and many feeds escape them twice.
    if (!isHtml) return normalizeWhitespace(isAtom ? value : decodeHtmlEntities(value));
    elementsLeft -= value.split("<").length - 1;
    if (elementsLeft < 0) return stripHtmlFallback(value).text;
    const html = document.createElement("div");
    html.innerHTML = value;
    return htmlText(html);
  };
  let title: string | undefined;
  const lines: string[] = [];
  const unread = [feed];
  for (let element = unread.pop(); element; element = unread.pop()) {
    if (element.localName === "item" || element.localName === "entry") lines.push("");
    // Atom may hold XHTML as elements. They belong to the field around them, so nothing is read twice.
    const child = element.firstElementChild;
    if (child && child.namespaceURI !== XHTML) {
      for (const inner of [...element.children].reverse()) unread.push(inner);
      continue;
    }
    const text = fieldText(element);
    if (!text) continue;
    if (element.localName === "title") title ??= text;
    lines.push(text);
  }
  return { title: title ?? "Untitled", text: normalizeArticleText(lines.join("\n")) };
}

const ARTICLE_BLOCKS =
  "p, div, section, article, h1, h2, h3, h4, h5, h6, ul, ol, dl, dt, dd, table, caption, pre, blockquote, figure, figcaption, hr";

/** Article text with blocks, list items and table rows on their own lines, and link addresses kept. */
function articleText(article: Element): string {
  for (const link of article.querySelectorAll("a[href]")) {
    const address = unseenLinkAddress(link);
    if (address && link.textContent?.trim()) link.append(` (${address})`);
  }
  for (const element of article.querySelectorAll("br")) element.replaceWith("\n");
  for (const block of article.querySelectorAll(ARTICLE_BLOCKS)) {
    block.before("\n");
    block.after("\n");
  }
  for (const item of article.querySelectorAll("li")) {
    const first = item.firstChild;
    if (first?.nodeName === "#text") first.textContent = (first.textContent ?? "").trimStart();
    item.before("\n- ");
  }
  for (const row of article.querySelectorAll("tr")) {
    // A row holding a table or code is page layout: its lines must survive.
    if (row.querySelector("table, pre")) {
      for (const cell of row.children) cell.append("\n");
    } else {
      row.textContent = Array.from(row.children, (cell) =>
        normalizeWhitespace(cell.textContent ?? ""),
      ).join(" | ");
    }
    row.after("\n");
  }
  return normalizeArticleText(article.textContent ?? "");
}

/** A link's web address, unless its text already is that address. */
function unseenLinkAddress(link: Element): string | undefined {
  const href = link.getAttribute("href")?.trim();
  return href && /^https?:\/\//i.test(href) && link.textContent?.trim() !== href ? href : undefined;
}

/** Read text for older message keys, the inbox body, and the delivery prompt. */
export async function htmlTextWithOmissions(
  html: string,
  omitSelector: string,
): Promise<{ originalText: string; text: string; filteredText: string }> {
  const { JSDOM } = await import("jsdom");
  // JSDOM runs no scripts and loads nothing unless asked to.
  const { document, HTMLElement, SVGElement } = new JSDOM(html).window;
  for (const element of document.querySelectorAll("head, script, style, template")) {
    element.remove();
  }
  for (const element of document.querySelectorAll("br")) element.replaceWith("\n");
  for (const element of document.querySelectorAll("p, div, li, tr, h1, h2, h3, h4, h5, h6")) {
    element.append("\n");
  }
  const originalText = normalizeArticleText(document.body?.textContent ?? "");
  for (const element of document.querySelectorAll("[hidden], [style]")) {
    if (!(element instanceof HTMLElement || element instanceof SVGElement)) continue;
    const { display, visibility, fontSize } = element.style;
    if (
      element.hasAttribute("hidden") ||
      display === "none" ||
      visibility === "hidden" ||
      Number.parseFloat(fontSize) === 0
    ) {
      element.remove();
    }
  }
  for (const element of document.querySelectorAll("blockquote, hr")) element.append("\n");
  for (const element of document.querySelectorAll("td, th")) element.append("\t");
  for (const link of document.querySelectorAll("a[href]")) {
    const address = unseenLinkAddress(link);
    if (address) link.append(` (${address})`);
  }
  const text = normalizeArticleText(document.body?.textContent ?? "");
  const omitted = document.querySelectorAll(omitSelector);
  if (!omitted.length) return { originalText, text, filteredText: text };
  for (const element of omitted) element.remove();
  return {
    originalText,
    text,
    filteredText: normalizeArticleText(document.body?.textContent ?? ""),
  };
}

// These scans give the same result as the obvious regexes (/<title[^>]*>([\s\S]*?)<\/title>/i,
// /<script[^>]*>[\s\S]*?<\/script>/gi, /<[^>]+>/g), which backtrack quadratically on unclosed tags.
function stripHtmlFallback(html: string): { title: string; text: string } {
  const titleOpen = forwardSearch(html, "<title")(0);
  const titleEnd = titleOpen === -1 ? -1 : html.indexOf(">", titleOpen);
  const titleClose = titleEnd === -1 ? -1 : forwardSearch(html, "</title>")(titleEnd + 1);
  const title = titleClose === -1 ? "" : html.slice(titleEnd + 1, titleClose);
  const text = stripTags(removeElements(removeElements(html, "script"), "style"));
  // Entities decode after the tags are gone, so an escaped "&lt;b&gt;" stays text.
  return {
    title: normalizeWhitespace(decodeHtmlEntities(title)) || "Untitled",
    text: normalizeArticleText(decodeHtmlEntities(text)),
  };
}

/** Finds a case-insensitive literal at or after `from`; calls must not move backwards. */
function forwardSearch(text: string, literal: string): (from: number) => number {
  const pattern = new RegExp(literal, "gi");
  let found = -2;
  return (from) => {
    if (found === -1 || found >= from) return found;
    pattern.lastIndex = from;
    found = pattern.exec(text)?.index ?? -1;
    return found;
  };
}

function removeElements(html: string, name: string): string {
  const open = forwardSearch(html, `<${name}`);
  const end = forwardSearch(html, ">");
  const close = forwardSearch(html, `</${name}>`);
  let kept = "";
  let position = 0;
  for (;;) {
    const start = open(position);
    const startEnd = start === -1 ? -1 : end(start);
    const finish = startEnd === -1 ? -1 : close(startEnd + 1);
    // A later opener cannot find a closer this one missed.
    if (finish === -1) break;
    kept += html.slice(position, start);
    position = finish + name.length + 3;
  }
  return kept + html.slice(position);
}

function stripTags(html: string): string {
  let text = "";
  let position = 0;
  for (;;) {
    const start = html.indexOf("<", position);
    const end = start === -1 ? -1 : html.indexOf(">", start + 1);
    if (end === -1) break;
    // "<>" is text, not an empty tag.
    text += end === start + 1 ? html.slice(position, end) : `${html.slice(position, start)} `;
    position = end === start + 1 ? end : end + 1;
  }
  return text + html.slice(position);
}

function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function normalizeArticleText(text: string): string {
  // Collapse runs before trimming line ends: /[ \t]+\n/ rescans long runs quadratically.
  return text
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
