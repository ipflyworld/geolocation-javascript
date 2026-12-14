/*!
 * IPFly SDK v1.0.0
 * High-performance JavaScript client for the IPFly.World Geolocation API (https://ipfly.world)
 *
 * Features:
 *  - Zero dependencies, unminified
 *  - Works as <script> global (window.IPFly), CommonJS, or ES module
 *  - In-memory / localStorage / sessionStorage response caching with TTL + LRU eviction
 *  - Automatic retry with exponential backoff + jitter (5xx / network errors only)
 *  - In-flight request de-duplication (two calls for the same IP share one network request)
 *  - Client-side rate limiting (token bucket) to smooth bursts
 *  - Batch lookups with configurable concurrency
 *  - AbortController / timeout support per request
 *  - Lifecycle hooks: onRequest, onResponse, onError, onCacheHit
 *  - Typed error object (IPFlyError) with .status and .code
 *
 * (c) IPFly SDK contributors — MIT License
 *
 * SECURITY NOTE: IPFly.World recommend never exposing your API token in
 * client-side code a visitor can inspect (view-source, network tab, extracted
 * from a bundle).
 * On production use on a public website you should either:
 *   (a) Proxy requests through your own backend and point `baseURL` at that
 *       proxy (recommended), or
 *   (b) Restrict the token's allowed origins/domains in your IPFly dashboard
 *       so a stolen token is useless from anywhere else.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else if (typeof define === 'function' && define.amd) {
    define([], factory);
  } else {
    root.IPFly = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DEFAULT_BASE_URL = 'https://ipfly.world/api';
  var DEFAULT_CACHE_TTL = 5 * 60 * 1000; // 5 minutes
  var DEFAULT_CACHE_MAX_SIZE = 500;
  var IPV4_RE = /^(\d{1,3}\.){3}\d{1,3}$/;
  var IPV6_RE = /^([0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4}$/;

  // ---------------------------------------------------------------------
  // Utilities
  // ---------------------------------------------------------------------

  function isValidIP(ip) {
    if (typeof ip !== 'string' || ip.length === 0) return false;
    if (IPV4_RE.test(ip)) {
      return ip.split('.').every(function (octet) {
        return Number(octet) >= 0 && Number(octet) <= 255;
      });
    }
    return IPV6_RE.test(ip);
  }

  function now() {
    return Date.now();
  }

  function sleep(ms) {
    return new Promise(function (resolve) {
      setTimeout(resolve, ms);
    });
  }

  function jitteredBackoff(attempt, baseDelay) {
    var exp = baseDelay * Math.pow(2, attempt);
    var jitter = Math.random() * baseDelay;
    return Math.min(exp + jitter, 30000); // cap at 30s
  }

  function buildQuery(params) {
    var parts = [];
    for (var key in params) {
      if (params.hasOwnProperty(key) && params[key] !== undefined && params[key] !== null) {
        parts.push(encodeURIComponent(key) + '=' + encodeURIComponent(params[key]));
      }
    }
    return parts.join('&');
  }

  function cacheKeyFor(ip, include) {
    return (ip || '__self__') + '|' + (include || '');
  }

  // ---------------------------------------------------------------------
  // Error type
  // ---------------------------------------------------------------------

  function IPFlyError(message, status, code, cause) {
    var err = new Error(message);
    err.name = 'IPFlyError';
    err.status = status || null;
    err.code = code || 'UNKNOWN';
    err.cause = cause || null;
    if (Error.captureStackTrace) Error.captureStackTrace(err, IPFlyError);
    return err;
  }

  // ---------------------------------------------------------------------
  // Pluggable cache backends
  // ---------------------------------------------------------------------

  function MemoryStore() {
    this.map = new Map();
  }
  MemoryStore.prototype.get = function (key) {
    return this.map.has(key) ? this.map.get(key) : null;
  };
  MemoryStore.prototype.set = function (key, value) {
    // LRU touch: delete then re-insert so it's "most recent"
    this.map.delete(key);
    this.map.set(key, value);
  };
  MemoryStore.prototype.delete = function (key) {
    this.map.delete(key);
  };
  MemoryStore.prototype.keys = function () {
    return Array.from(this.map.keys());
  };
  MemoryStore.prototype.size = function () {
    return this.map.size;
  };
  MemoryStore.prototype.clear = function () {
    this.map.clear();
  };

  function WebStorageStore(storage, namespace) {
    this.storage = storage;
    this.ns = namespace || 'ipfly:';
  }
  WebStorageStore.prototype._k = function (key) {
    return this.ns + key;
  };
  WebStorageStore.prototype.get = function (key) {
    try {
      var raw = this.storage.getItem(this._k(key));
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  };
  WebStorageStore.prototype.set = function (key, value) {
    try {
      this.storage.setItem(this._k(key), JSON.stringify(value));
    } catch (e) {
      /* quota exceeded or unavailable — fail silently, cache is best-effort */
    }
  };
  WebStorageStore.prototype.delete = function (key) {
    try {
      this.storage.removeItem(this._k(key));
    } catch (e) {}
  };
  WebStorageStore.prototype.keys = function () {
    var out = [];
    try {
      for (var i = 0; i < this.storage.length; i++) {
        var k = this.storage.key(i);
        if (k && k.indexOf(this.ns) === 0) out.push(k.slice(this.ns.length));
      }
    } catch (e) {}
    return out;
  };
  WebStorageStore.prototype.size = function () {
    return this.keys().length;
  };
  WebStorageStore.prototype.clear = function () {
    var self = this;
    this.keys().forEach(function (k) {
      self.delete(k);
    });
  };

  // ---------------------------------------------------------------------
  // Cache manager: TTL + size-bounded LRU on top of a store
  // ---------------------------------------------------------------------

  function CacheManager(options) {
    this.enabled = options.enabled !== false;
    this.ttl = typeof options.ttl === 'number' ? options.ttl : DEFAULT_CACHE_TTL;
    this.maxSize = typeof options.maxSize === 'number' ? options.maxSize : DEFAULT_CACHE_MAX_SIZE;

    if (options.storage === 'localStorage' && typeof localStorage !== 'undefined') {
      this.store = new WebStorageStore(localStorage);
    } else if (options.storage === 'sessionStorage' && typeof sessionStorage !== 'undefined') {
      this.store = new WebStorageStore(sessionStorage);
    } else {
      this.store = new MemoryStore();
    }
  }

  CacheManager.prototype.get = function (key) {
    if (!this.enabled) return null;
    var entry = this.store.get(key);
    if (!entry) return null;
    if (now() - entry.storedAt > this.ttl) {
      this.store.delete(key);
      return null;
    }
    return entry.value;
  };

  CacheManager.prototype.set = function (key, value) {
    if (!this.enabled) return;
    this._evictIfNeeded();
    this.store.set(key, { value: value, storedAt: now() });
  };

  CacheManager.prototype._evictIfNeeded = function () {
    if (this.store.size() < this.maxSize) return;
    var keys = this.store.keys();
    // MemoryStore's Map preserves insertion order -> keys[0] is least recently used.
    var toEvict = keys.slice(0, Math.max(1, keys.length - this.maxSize + 1));
    var self = this;
    toEvict.forEach(function (k) {
      self.store.delete(k);
    });
  };

  CacheManager.prototype.clear = function () {
    this.store.clear();
  };

  CacheManager.prototype.stats = function () {
    return { enabled: this.enabled, size: this.store.size(), ttl: this.ttl, maxSize: this.maxSize };
  };

  // ---------------------------------------------------------------------
  // Simple token-bucket rate limiter (client-side courtesy limiter)
  // ---------------------------------------------------------------------

  function RateLimiter(maxPerSecond) {
    this.capacity = maxPerSecond > 0 ? maxPerSecond : Infinity;
    this.tokens = this.capacity;
    this.lastRefill = now();
    this.queue = [];
  }

  RateLimiter.prototype._refill = function () {
    if (this.capacity === Infinity) return;
    var elapsed = (now() - this.lastRefill) / 1000;
    this.tokens = Math.min(this.capacity, this.tokens + elapsed * this.capacity);
    this.lastRefill = now();
  };

  RateLimiter.prototype.schedule = function () {
    var self = this;
    if (this.capacity === Infinity) return Promise.resolve();
    return new Promise(function (resolve) {
      function tryAcquire() {
        self._refill();
        if (self.tokens >= 1) {
          self.tokens -= 1;
          resolve();
        } else {
          setTimeout(tryAcquire, 50);
        }
      }
      tryAcquire();
    });
  };

  // ---------------------------------------------------------------------
  // Main client
  // ---------------------------------------------------------------------

  /**
   * @param {Object} config
   * @param {string} config.token - Your IPFly API token (required)
   * @param {string} [config.baseURL] - API base URL, override to point at your own proxy
   * @param {string} [config.include] - Extra field sets to request, e.g. "security"
   * @param {number} [config.timeout=8000] - Per-request timeout in ms
   * @param {number} [config.retries=2] - Retry attempts on 5xx/network failure
   * @param {number} [config.retryDelay=300] - Base delay (ms) for exponential backoff
   * @param {number} [config.rateLimit=0] - Max requests/second issued by this client (0 = unlimited)
   * @param {number} [config.concurrency=6] - Max parallel requests for batchLookup
   * @param {Object} [config.cache] - Cache options
   * @param {boolean} [config.cache.enabled=true]
   * @param {number} [config.cache.ttl=300000] - Cache TTL in ms
   * @param {number} [config.cache.maxSize=500] - Max cached entries before LRU eviction
   * @param {'memory'|'localStorage'|'sessionStorage'} [config.cache.storage='memory']
   * @param {Function} [config.fetch] - Custom fetch implementation (defaults to global fetch)
   * @param {boolean} [config.debug=false] - Console-log internal lifecycle events
   * @param {Function} [config.onRequest] - Hook: (ip, url) => void
   * @param {Function} [config.onResponse] - Hook: (ip, data, fromCache) => void
   * @param {Function} [config.onError] - Hook: (ip, error) => void
   */
  function IPFlyClient(config) {
    config = config || {};
    if (!config.token) {
      throw IPFlyError('IPFly: a `token` is required to create a client.', null, 'MISSING_TOKEN');
    }

    this.token = config.token;
    this.baseURL = config.baseURL || DEFAULT_BASE_URL;
    this.include = config.include || null;
    this.timeout = typeof config.timeout === 'number' ? config.timeout : 8000;
    this.retries = typeof config.retries === 'number' ? config.retries : 2;
    this.retryDelay = typeof config.retryDelay === 'number' ? config.retryDelay : 300;
    this.concurrency = typeof config.concurrency === 'number' ? config.concurrency : 6;
    this.debug = !!config.debug;

    this._fetch = config.fetch || (typeof fetch !== 'undefined' ? fetch.bind(typeof window !== 'undefined' ? window : undefined) : null);
    if (!this._fetch) {
      throw IPFlyError(
        'IPFly: no `fetch` implementation available. Provide one via config.fetch (e.g. node-fetch) in non-browser environments.',
        null,
        'NO_FETCH'
      );
    }

    this.cache = new CacheManager(config.cache || {});
    this.limiter = new RateLimiter(config.rateLimit || 0);
    this._inFlight = new Map(); // de-duplication of concurrent identical requests

    this.hooks = {
      onRequest: config.onRequest || null,
      onResponse: config.onResponse || null,
      onError: config.onError || null,
      onCacheHit: config.onCacheHit || null
    };
  }

  IPFlyClient.prototype._log = function () {
    if (this.debug && typeof console !== 'undefined') {
      var args = ['[IPFly]'].concat(Array.prototype.slice.call(arguments));
      console.log.apply(console, args);
    }
  };

  /**
   * Core single-IP lookup. Pass no IP (or null) to geolocate the caller.
   * @param {string|null} [ip]
   * @param {Object} [options]
   * @param {string} [options.include] - Overrides client-level `include` for this call
   * @param {boolean} [options.skipCache=false] - Force a fresh network request
   * @param {AbortSignal} [options.signal] - External AbortSignal to cancel the request
   * @returns {Promise<Object>} Parsed IPFly response
   */
  IPFlyClient.prototype.lookup = function (ip, options) {
    var self = this;
    options = options || {};

    if (ip && !isValidIP(ip)) {
      return Promise.reject(IPFlyError('IPFly: "' + ip + '" is not a valid IPv4/IPv6 address.', null, 'INVALID_IP'));
    }

    var include = options.include !== undefined ? options.include : self.include;
    var cacheKey = cacheKeyFor(ip, include);

    if (!options.skipCache) {
      var cached = self.cache.get(cacheKey);
      if (cached) {
        self._log('cache hit', cacheKey);
        if (self.hooks.onCacheHit) self.hooks.onCacheHit(ip, cached);
        return Promise.resolve(cached);
      }
    }

    // De-duplicate identical concurrent requests.
    if (self._inFlight.has(cacheKey)) {
      self._log('joining in-flight request', cacheKey);
      return self._inFlight.get(cacheKey);
    }

    var promise = self.limiter
      .schedule()
      .then(function () {
        return self._requestWithRetry(ip, include, options.signal, 0);
      })
      .then(function (data) {
        self.cache.set(cacheKey, data);
        self._inFlight.delete(cacheKey);
        if (self.hooks.onResponse) self.hooks.onResponse(ip, data, false);
        return data;
      })
      .catch(function (err) {
        self._inFlight.delete(cacheKey);
        if (self.hooks.onError) self.hooks.onError(ip, err);
        throw err;
      });

    self._inFlight.set(cacheKey, promise);
    return promise;
  };

  /** Convenience alias: geolocate the caller's own IP. */
  IPFlyClient.prototype.lookupSelf = function (options) {
    return this.lookup(null, options);
  };

  /**
   * Look up many IPs with bounded concurrency. Never rejects as a whole batch;
   * each result is either { ip, ok: true, data } or { ip, ok: false, error }.
   * @param {string[]} ips
   * @param {Object} [options] - Same options as `lookup`, plus `concurrency` override
   */
  IPFlyClient.prototype.batchLookup = function (ips, options) {
    var self = this;
    options = options || {};
    var concurrency = options.concurrency || self.concurrency;
    var results = new Array(ips.length);
    var idx = 0;

    function worker() {
      if (idx >= ips.length) return Promise.resolve();
      var current = idx++;
      var ip = ips[current];
      return self
        .lookup(ip, options)
        .then(function (data) {
          results[current] = { ip: ip, ok: true, data: data };
        })
        .catch(function (error) {
          results[current] = { ip: ip, ok: false, error: error };
        })
        .then(worker);
    }

    var workers = [];
    for (var i = 0; i < Math.min(concurrency, ips.length); i++) {
      workers.push(worker());
    }
    return Promise.all(workers).then(function () {
      return results;
    });
  };

  IPFlyClient.prototype._requestWithRetry = function (ip, include, externalSignal, attempt) {
    var self = this;
    return self._doRequest(ip, include, externalSignal).catch(function (err) {
      var retriable = err.code === 'NETWORK_ERROR' || err.code === 'TIMEOUT' || (err.status && err.status >= 500);
      if (retriable && attempt < self.retries) {
        var delay = jitteredBackoff(attempt, self.retryDelay);
        self._log('retrying', ip, 'attempt', attempt + 1, 'after', Math.round(delay) + 'ms');
        return sleep(delay).then(function () {
          return self._requestWithRetry(ip, include, externalSignal, attempt + 1);
        });
      }
      throw err;
    });
  };

  IPFlyClient.prototype._doRequest = function (ip, include, externalSignal) {
    var self = this;
    var params = { token: self.token };
    if (ip) params.ip = ip;
    if (include) params.include = include;
    var url = self.baseURL + '?' + buildQuery(params);

    self._log('request', url.replace(self.token, '***'));
    if (self.hooks.onRequest) self.hooks.onRequest(ip, url);

    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timeoutId = null;
    if (controller) {
      if (externalSignal) {
        if (externalSignal.aborted) controller.abort();
        else externalSignal.addEventListener('abort', function () { controller.abort(); });
      }
      timeoutId = setTimeout(function () { controller.abort(); }, self.timeout);
    }

    return self
      ._fetch(url, controller ? { signal: controller.signal } : {})
      .then(function (res) {
        if (timeoutId) clearTimeout(timeoutId);
        return res
          .json()
          .catch(function () {
            throw IPFlyError('IPFly: response was not valid JSON.', res.status, 'BAD_RESPONSE');
          })
          .then(function (body) {
            if (!res.ok) {
              var message = (body && body.message) || 'IPFly request failed with status ' + res.status;
              throw IPFlyError(message, res.status, body && body.code ? body.code : 'HTTP_ERROR', body);
            }
            return body;
          });
      })
      .catch(function (err) {
        if (timeoutId) clearTimeout(timeoutId);
        if (err && err.name === 'IPFlyError') throw err;
        if (err && err.name === 'AbortError') {
          throw IPFlyError('IPFly: request timed out or was aborted.', null, 'TIMEOUT', err);
        }
        throw IPFlyError('IPFly: network error — ' + (err && err.message ? err.message : String(err)), null, 'NETWORK_ERROR', err);
      });
  };

  IPFlyClient.prototype.clearCache = function () {
    this.cache.clear();
  };

  IPFlyClient.prototype.cacheStats = function () {
    return this.cache.stats();
  };

  IPFlyClient.prototype.destroy = function () {
    this._inFlight.clear();
    this.cache.clear();
  };

  return {
    Client: IPFlyClient,
    createClient: function (config) {
      return new IPFlyClient(config);
    },
    isValidIP: isValidIP,
    IPFlyError: IPFlyError,
    VERSION: '1.0.0'
  };
});
