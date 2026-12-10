/**
 * API client — communicates with the unified analysis backend.
 *
 * Supports both:
 *   - Node.js / Express unified API gateway (default on port 5000: /api/extension/analyze-url)
 *   - FastAPI analysis engine (on port 8000: /api/analyze/url)
 *
 * Automatically falls back to ensure reliable URL and page analysis.
 * PRIVACY: Never sends passwords, cookies, tokens, or form values.
 * Only sends structural metadata collected by the content script.
 */

import type { AnalysisResponse, PageMetadata } from '../types';

const DEFAULT_BASE_URL = 'http://localhost:5000';
const FASTAPI_FALLBACK_URL = 'http://localhost:8000';

async function getApiBaseUrl(): Promise<string> {
  return new Promise((resolve) => {
    chrome.storage.local.get(['settings', 'apiBaseUrl'], (result) => {
      resolve(result.settings?.apiBaseUrl || result.apiBaseUrl || DEFAULT_BASE_URL);
    });
  });
}

async function fetchWithTimeout(
  url: string,
  options: RequestInit,
  timeoutMs = 15000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
    });
    return response;
  } finally {
    clearTimeout(timer);
  }
}

// ── API Methods ────────────────────────────────────────────────────────────────

/**
 * Analyze a URL only (fast — no page content sent).
 * Uses the common analysis endpoint shared with the main web application.
 */
export async function analyzeUrl(url: string): Promise<AnalysisResponse> {
  const base = await getApiBaseUrl();

  // Determine primary endpoint path based on target port/server
  const isNodeGateway = base.includes('5000') || base.includes('api/extension');
  const primaryEndpoint = isNodeGateway
    ? `${base}/api/extension/analyze-url`
    : `${base}/api/analyze/url`;

  try {
    const response = await fetchWithTimeout(
      primaryEndpoint,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      }
    );

    if (response.ok) {
      return response.json() as Promise<AnalysisResponse>;
    }
  } catch {
    // Primary failed, attempt secondary backend
  }

  // Fallback to FastAPI or Node gateway if primary failed
  const fallbackEndpoint = isNodeGateway
    ? `${FASTAPI_FALLBACK_URL}/api/analyze/url`
    : `${DEFAULT_BASE_URL}/api/extension/analyze-url`;

  const fallbackResponse = await fetchWithTimeout(
    fallbackEndpoint,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    }
  );

  if (!fallbackResponse.ok) {
    const text = await fallbackResponse.text();
    throw new Error(`API error ${fallbackResponse.status}: ${text.slice(0, 200)}`);
  }

  return fallbackResponse.json() as Promise<AnalysisResponse>;
}

/**
 * Analyze a full page using safely-collected metadata.
 * The metadata never includes passwords, form values, or cookies.
 */
export async function analyzePage(meta: PageMetadata): Promise<AnalysisResponse> {
  const base = await getApiBaseUrl();

  // Truncate visible text to 5000 chars max
  const safeText = (meta.visibleText || '').slice(0, 5000);

  const payload = {
    url: meta.url,
    title: meta.title?.slice(0, 256),
    meta_description: meta.metaDescription?.slice(0, 512),
    visible_text: safeText,
    form_count: meta.formCount,
    password_field_count: meta.passwordFieldCount,
    external_script_count: meta.externalScriptCount,
    iframe_count: meta.iframeCount,
    link_count: meta.linkCount,
    external_links: (meta.externalLinks || []).slice(0, 20),
  };

  const isNodeGateway = base.includes('5000');
  const primaryEndpoint = isNodeGateway
    ? `${base}/api/extension/analyze-page`
    : `${base}/api/analyze/page`;

  try {
    const response = await fetchWithTimeout(
      primaryEndpoint,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }
    );

    if (response.ok) {
      return response.json() as Promise<AnalysisResponse>;
    }
  } catch {
    // Attempt secondary
  }

  const fallbackEndpoint = isNodeGateway
    ? `${FASTAPI_FALLBACK_URL}/api/analyze/page`
    : `${DEFAULT_BASE_URL}/api/extension/analyze-page`;

  const fallbackResponse = await fetchWithTimeout(
    fallbackEndpoint,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }
  );

  if (!fallbackResponse.ok) {
    const text = await fallbackResponse.text();
    throw new Error(`API error ${fallbackResponse.status}: ${text.slice(0, 200)}`);
  }

  return fallbackResponse.json() as Promise<AnalysisResponse>;
}

/**
 * Health check — verify unified backend is reachable.
 */
export async function healthCheck(): Promise<boolean> {
  try {
    const base = await getApiBaseUrl();
    const endpoint = base.includes('5000') ? `${base}/api/extension/health` : `${base}/api/health`;
    const response = await fetchWithTimeout(endpoint, { method: 'GET' }, 4000);
    return response.ok;
  } catch {
    try {
      const fallback = await fetchWithTimeout(`${FASTAPI_FALLBACK_URL}/api/health`, { method: 'GET' }, 3000);
      return fallback.ok;
    } catch {
      return false;
    }
  }
}
