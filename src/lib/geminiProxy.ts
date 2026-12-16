import { normalizeModelId, uint8ArrayToBase64 } from './ttsRouting';

export const GEMINI_PROXY_BASE_URL = 'https://zesty-terrapin-8641.behradb2xbox.deno.net';
export const GEMINI_PROXY_API_KEY = 'b2_gm_aca78e934d069689efb1bc5e332b272cf1a68101848dcb5b';

/**
 * Build a direct Gemini v1beta `:generateContent` URL against the Deno Deploy transparent proxy.
 * Never appends a `?key=` query parameter; authentication is always sent via `x-goog-api-key`.
 */
export function buildGeminiGenerateContentUrl(
  model: string,
  baseUrl = GEMINI_PROXY_BASE_URL,
): string {
  const cleanBase = baseUrl.trim().replace(/\/+$/, '');
  const cleanModel = normalizeModelId(model);
  if (!cleanModel) {
    throw new Error(`Invalid Gemini model identifier: "${model}"`);
  }
  return `${cleanBase}/v1beta/models/${cleanModel}:generateContent`;
}

/**
 * Build standard JSON headers with the Deno Deploy transparent proxy key.
 */
export function buildGeminiProxyHeaders(
  apiKey = GEMINI_PROXY_API_KEY,
): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'x-goog-api-key': apiKey,
  };
}

/**
 * Resolve a public static asset path safely relative to Vite's `BASE_URL`
 * (works on root `/`, GitHub Pages `./`, or subpath `/repo-name/`).
 */
export function resolvePublicAssetUrl(
  assetPath: string,
  baseUrl?: string,
): string {
  const rawBase =
    baseUrl !== undefined
      ? baseUrl
      : (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL || './';
  const normalizedBase = rawBase.endsWith('/') ? rawBase : `${rawBase}/`;
  const cleanPath = assetPath.replace(/^\/+/, '');
  return `${normalizedBase}${cleanPath}`;
}

/**
 * Decode a base64 string into a Uint8Array safely in browser and Node runtimes.
 */
export function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Encode an ArrayBuffer to base64 without call-stack overflow on large audio clips.
 */
export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  return uint8ArrayToBase64(new Uint8Array(buffer));
}

export interface GeminiProxyResponse<T = unknown> {
  ok: boolean;
  status: number;
  data?: T;
  errorText?: string;
}

/**
 * Send a JSON POST request to `${GEMINI_PROXY_BASE_URL}/v1beta/models/${model}:generateContent`
 * authenticated with the `x-goog-api-key` header.
 */
export async function postGeminiGenerateContent<T = unknown>(
  model: string,
  body: Record<string, unknown>,
  options?: {
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
    baseUrl?: string;
    apiKey?: string;
  },
): Promise<GeminiProxyResponse<T>> {
  const fetchFn = options?.fetchImpl ?? fetch;
  const endpoint = buildGeminiGenerateContentUrl(model, options?.baseUrl);

  const response = await fetchFn(endpoint, {
    method: 'POST',
    headers: buildGeminiProxyHeaders(options?.apiKey),
    signal: options?.signal,
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    return {
      ok: false,
      status: response.status,
      errorText,
    };
  }

  const data = (await response.json()) as T;
  return {
    ok: true,
    status: response.status,
    data,
  };
}
