export = IPFly;

declare namespace IPFly {
  const VERSION: string;
  function isValidIP(ip: unknown): ip is string;

  interface LookupData {
    ip?: string;
    country_code2?: string;
    country_code3?: string;
    country_name?: string;
    city?: string;
    state_prov?: string;
    latitude?: number | string;
    longitude?: number | string;
    security?: { is_vpn?: boolean; [key: string]: unknown };
    [field: string]: unknown;
  }
  interface LookupError extends Error {
    name: 'IPFlyError';
    code: string;
    status: number | null;
    cause: unknown;
  }
  function IPFlyError(message: string, status?: number | null, code?: string, cause?: unknown): LookupError;
  interface LookupOptions {
    include?: string | null;
    skipCache?: boolean;
    signal?: AbortSignal;
  }
  type BatchResult =
    | { ip: string; ok: true; data: LookupData }
    | { ip: string; ok: false; error: Error };
  interface ClientOptions {
    token: string;
    baseURL?: string;
    include?: string;
    timeout?: number;
    retries?: number;
    retryDelay?: number;
    rateLimit?: number;
    concurrency?: number;
    cache?: {
      enabled?: boolean;
      ttl?: number;
      maxSize?: number;
      storage?: 'memory' | 'localStorage' | 'sessionStorage';
    };
    fetch?: (url: string, init: { signal?: AbortSignal }) => Promise<{
      ok: boolean; status: number; json(): Promise<unknown>;
    }>;
    debug?: boolean;
    /** The URL contains the API token. Do not log it. */
    onRequest?: (ip: string | null | undefined, url: string) => void;
    onResponse?: (ip: string | null | undefined, data: LookupData, fromCache: boolean) => void;
    onCacheHit?: (ip: string | null | undefined, data: LookupData) => void;
    onError?: (ip: string | null | undefined, error: Error) => void;
  }
  class Client {
    constructor(options: ClientOptions);
    lookup(ip?: string | null, options?: LookupOptions): Promise<LookupData>;
    lookupSelf(options?: LookupOptions): Promise<LookupData>;
    batchLookup(ips: readonly string[], options?: LookupOptions & { concurrency?: number }): Promise<BatchResult[]>;
    clearCache(): void;
    cacheStats(): { enabled: boolean; size: number; ttl: number; maxSize: number };
    destroy(): void;
  }
  function createClient(options: ClientOptions): Client;
}
