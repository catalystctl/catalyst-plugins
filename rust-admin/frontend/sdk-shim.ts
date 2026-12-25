/**
 * Локальная замена публичного SDK `@catalyst/plugin-sdk/frontend` для сборки
 * вне клона catalyst-plugins (когда рядом нет папки `sdk-frontend`).
 *
 * Повторяет контракт SDK и используется vite-конфигом ТОЛЬКО как fallback:
 * если папка `../sdk-frontend/index.ts` существует (плагин лежит в клоне
 * catalyst-plugins или собирается официальным `scripts/build-bundles.mjs`),
 * подключается настоящий SDK.
 */

export interface PluginApiResponse<T = any> {
  success: boolean;
  data?: T;
  error?: string;
  [key: string]: any;
}

export interface FrontendPluginManifest {
  name: string;
  version: string;
  displayName: string;
  description: string;
  author: string;
}

export type FrontendPluginDefinition = Record<string, any>;

export function createFrontendPlugin<T extends FrontendPluginDefinition>(options: T): T {
  return options;
}

export function createPluginApi<T = any>(pluginName: string) {
  const base = (typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_API_URL) || '';

  async function request<R>(path: string, method: string, body?: unknown): Promise<PluginApiResponse<R>> {
    const url = `${base}/api/plugins/${pluginName}/${String(path).replace(/^\//, '')}`;
    try {
      const res = await fetch(url, {
        method,
        credentials: 'include',
        headers: body !== undefined && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {},
        body: body !== undefined ? (body instanceof FormData ? body : JSON.stringify(body)) : undefined,
      });
      if (!res.ok) {
        let error = `HTTP ${res.status}`;
        try {
          const errBody = await res.json();
          error = errBody?.error || errBody?.message || error;
        } catch {
          /* тело не JSON — оставляем HTTP-код */
        }
        return { success: false, error };
      }
      const data = await res.json();
      if (data && typeof data === 'object' && 'success' in data) return data as PluginApiResponse<R>;
      return { success: true, data };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Network error' };
    }
  }

  return {
    get<R = T>(path: string) {
      return request<R>(path, 'GET');
    },
    post<R = T>(path: string, body?: unknown) {
      return request<R>(path, 'POST', body);
    },
    put<R = T>(path: string, body?: unknown) {
      return request<R>(path, 'PUT', body);
    },
    patch<R = T>(path: string, body?: unknown) {
      return request<R>(path, 'PATCH', body);
    },
    del<R = T>(path: string) {
      return request<R>(path, 'DELETE');
    },
    delete<R = T>(path: string) {
      return request<R>(path, 'DELETE');
    },
  };
}
