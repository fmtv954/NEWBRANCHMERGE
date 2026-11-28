import { Readability } from '@mozilla/readability';
import { JSDOM } from 'jsdom';
import { safeFetchPublicText } from './ssrf-proxy.js';

export interface ExtractedWebArticle {
  url: string;
  title: string;
  byline: string | null;
  excerpt: string;
  textContent: string;
}

export async function extractReadableWebPage(targetUrl: string): Promise<ExtractedWebArticle> {
  const fetched = await safeFetchPublicText(targetUrl);
  const dom = new JSDOM(fetched.text, { url: fetched.finalUrl });
  try {
    const reader = new Readability(dom.window.document);
    const parsed = reader.parse();
    const cleanText = (parsed?.textContent ?? dom.window.document.body?.textContent ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 24_000);
    return {
      url: fetched.finalUrl,
      title: parsed?.title?.trim() || dom.window.document.title || fetched.finalUrl,
      byline: parsed?.byline ?? null,
      excerpt: parsed?.excerpt?.trim() || cleanText.slice(0, 320),
      textContent: cleanText,
    };
  } finally {
    dom.window.close();
  }
}
