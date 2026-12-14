# IPFly JavaScript and Node.js SDK · IP geolocation API

Turn a public IP into a country, city or time zone on the server with [IPFly](https://ipfly.world/). Run the lookup in a Node.js route or worker. Pass the two-letter code to a country picker and let the visitor change it. Reuse a client across requests so simultaneous lookups for the same IP can share one network call.

**Node.js 18+ · CommonJS · TypeScript declarations**

[SDK guide](https://ipfly.world/sdk/javascript) · [npm](https://www.npmjs.com/package/ipfly) · [Type definitions](index.d.ts) · [API reference](https://ipfly.world/documentation) · [All five SDKs](https://github.com/ipflyworld/geolocation-api#choose-your-integration)

[Quick example](#suggest-a-signup-country) · [Batch and bulk](#batch-and-bulk-lookups) · [API methods](#api) · [Errors](#error-handling)

## Install

```bash
npm install ipfly
```

Save as `lookup.cjs` in the project where you installed the package. For ESM, use `import IPFly from 'ipfly'` and `IPFly.createClient({ token: process.env.IPFLY_TOKEN })`.

[Create a key](https://ipfly.world/billing/) and set `IPFLY_TOKEN` in the server environment. Never put the key in a browser bundle, mobile app or committed file. The API uses a query parameter for authentication. Keep request URLs, callback arguments and raw exceptions out of logs.

## Suggest a signup country

```javascript
const { createClient } = require('ipfly');

const client = createClient({ token: process.env.IPFLY_TOKEN });
const ip = process.argv[2] || '8.8.8.8';

client.lookup(ip)
  .then(result => console.log(result.country_code2 || 'Unknown'))
  .catch(error => {
    console.error('IPFly lookup failed', error.status ?? error.code);
    process.exitCode = 1;
  });
```

Replace `8.8.8.8` with a public IPv4 address or try `2001:4860:4860::8888` for IPv6. Without an IP, the API looks up the caller's outbound address. For visitor geolocation, pass the IP your application obtains through its trusted proxy configuration.

> [!TIP]
> **SaaS integration**
>
> An Express handler can read `req.ip` after you configure trusted proxies. Return only `{ country: data.country_code2 ?? null }`. If you need the browser's language, ask the browser directly. Country alone cannot determine language.

## Batch and bulk lookups

| Task | Approach |
| --- | --- |
| Reuse the SDK cache and handle results in input order | `client.batchLookup(ips, { concurrency: 4 })` runs individual lookups with bounded concurrency. |
| Enrich up to 100 distinct IPs per HTTP request | [Bulk example](examples/bulk.cjs) sends JSON to `POST /api?bulk=true` and handles errors per row. |
| Add network risk signals | `client.lookup(ip, { include: 'security' })` requests optional data on eligible plans. Check for a missing `security` object before reading VPN or proxy flags. |

### Run from a clone

`node --test test/sdk.test.cjs` runs the local SDK tests. The examples use `require('..')` to load this checkout. The package also ships [TypeScript definitions](index.d.ts).

```bash
node examples/lookup.cjs
node examples/bulk.cjs
```

[Single IP example](examples/lookup.cjs) · [Bulk POST example](examples/bulk.cjs) · [Configuration](#configuration-reference) · [Error handling](#error-handling)

Both examples use your IPFly quota. A batch of 20 successful addresses uses 20 lookups even if a filter returns only five rows. Check `successful` and `matched` separately. Pause on HTTP 429 and review your usage before resuming.

### Customize the REST response

The [bulk example](examples/bulk.cjs) uses `fields=ip,country_code2`, `format=array` and `meta=true`. Edit its **HTTP query** to try the following options. The SDK's client methods have their own documented option sets.

| Goal | REST query parameters |
| --- | --- |
| Get a local time zone and currency | `fields=time_zone.name,currency.code` |
| Omit a hostname and keep empty coordinate keys | `exclude=hostname&mask=latitude,longitude` |
| Export a flat report | `fields=ip,city,currency.code&flat=true&compact=true` |
| Keep US rows in a batch | `fields=ip,country_code2&match=country_code2:US` |

With `flat=true`, read `currency.code` as one literal key. Without it, read `code` inside `currency`. Field selection depends on the plan. Treat IP location as approximate and let users override inferred defaults.

[Bulk API](https://ipfly.world/documentation#bulk) · [IP to location fields](https://ipfly.world/documentation#response-filtering) · [ASN and company data](https://ipfly.world/documentation#field-groups) · [Status codes](https://ipfly.world/documentation#errors)

## Configuration reference

All options are passed to `IPFly.createClient({ ... })`.

| Option | Type | Default | Description |
|---|---|---|---|
| `token` | `string` | **required** | Your IPFly API token. |
| `baseURL` | `string` | `https://ipfly.world/api` | Override to point at your own backend proxy. |
| `include` | `string` | `null` | Default `include` value sent with every request (e.g. `"security"`). Can be overridden per call. |
| `timeout` | `number` | `8000` | Per-request timeout in ms before the request is aborted. |
| `retries` | `number` | `2` | Retry attempts for network errors and `5xx` responses. `4xx` errors are never retried. |
| `retryDelay` | `number` | `300` | Base delay (ms) for exponential backoff between retries (jitter is added automatically). |
| `rateLimit` | `number` | `0` (unlimited) | Max requests/second this client will *issue*. Useful to stay comfortably under your plan's limits. |
| `concurrency` | `number` | `6` | Default max parallel requests for `batchLookup`. |
| `cache` | `object` | see below | Response cache settings. |
| `cache.enabled` | `boolean` | `true` | Set `false` to disable caching entirely. |
| `cache.ttl` | `number` | `300000` (5 min) | How long a cached response stays valid, in ms. |
| `cache.maxSize` | `number` | `500` | Max cached entries before least-recently-used entries are evicted. |
| `cache.storage` | `'memory' \| 'localStorage' \| 'sessionStorage'` | `'memory'` | Where cached responses are stored. Web Storage persists across page loads. |
| `fetch` | `function` | global `fetch` | Supply your own `fetch` implementation (e.g. `node-fetch`) for non-browser environments. |
| `debug` | `boolean` | `false` | Log internal lifecycle events to the console in development only. |
| `onRequest` | `(ip, url) => void` | `null` | Called before each network request. The URL includes the token. Do not log it. |
| `onResponse` | `(ip, data, fromCache) => void` | `null` | Hook fired after a successful lookup. |
| `onError` | `(ip, error) => void` | `null` | Hook fired when a lookup ultimately fails (after retries). |
| `onCacheHit` | `(ip, data) => void` | `null` | Hook fired when a cached response is served instead of a network call. |

---

## API

### `IPFly.createClient(config)`
Creates a new client instance. Equivalent to `new IPFly.Client(config)`.

### `client.lookup(ip?, options?)`
Look up a single IP. Omit `ip` (or pass `null`/`undefined`) to geolocate the caller.

```js
client.lookup('1.1.1.1', {
  include: 'security',   // overrides the client-level `include` for this call only
  skipCache: true,        // force a fresh network request, bypassing the cache
  signal: abortController.signal // optional AbortSignal to cancel this specific call
});
```
Returns a `Promise` that resolves with the parsed JSON response (see [Response shape](#response-shape)) or rejects with an `IPFlyError`.

### `client.lookupSelf(options?)`
Shorthand for `client.lookup(null, options)` — geolocates the caller's outbound IP.

### `client.batchLookup(ips, options?)`
Looks up an array of IPs with bounded concurrency (`options.concurrency` overrides the client default). This call **never rejects** — each entry in the resolved array is either a success or a failure record, so one bad IP doesn't stop the batch:

```js
const results = await client.batchLookup(['8.8.8.8', '1.1.1.1', 'not-an-ip']);
// [
//   { ip: '8.8.8.8', ok: true,  data: { ... } },
//   { ip: '1.1.1.1', ok: true,  data: { ... } },
//   { ip: 'not-an-ip', ok: false, error: IPFlyError }
// ]
```

### `client.clearCache()`
Empties the response cache immediately.

### `client.cacheStats()`
Returns `{ enabled, size, ttl, maxSize }` — useful for debugging or an admin/status panel.

### `client.destroy()`
Clears the cache and any in-flight request bookkeeping. Call this if you're tearing down a client instance (e.g. in a single-page app route change).

### `IPFly.isValidIP(ip)`
Standalone helper — validates an IPv4 or IPv6 string without making a request.

---

## Response shape

Successful lookups resolve with the same JSON structure IPFly's API returns, unchanged — see the [IPFly API docs](https://ipfly.world/documentation) for the full field reference. Your plan determines ASN and company data access. Request optional security signals with `include=security`.

```json
{
  "ip": "8.8.8.8",
  "hostname": "dns.google",
  "country_name": "United States",
  "city": "Mountain View",
  "latitude": "37.4056",
  "longitude": "-122.0775",
  "time_zone": { "name": "America/Los_Angeles", "...": "..." },
  "asn": { "asn": "AS15169", "name": "Google LLC", "...": "..." },
  "security": { "is_vpn": false, "is_tor": false, "...": "..." }
}
```

---

## Error handling

All failures reject with an `IPFlyError` (a standard `Error` subclass) carrying extra fields:

| Field | Description |
|---|---|
| `message` | Human-readable description. |
| `status` | HTTP status code, if the request reached the server (`null` for network/timeout errors). |
| `code` | Machine-readable code — see table below. |
| `cause` | The underlying error or response body, when available. |

| `code` | Meaning |
|---|---|
| `MISSING_TOKEN` | No token was supplied when creating the client. |
| `NO_FETCH` | No `fetch` implementation is available in this environment; supply one via `config.fetch`. |
| `INVALID_IP` | The IP string failed local validation before any request was sent. |
| `TIMEOUT` | The request exceeded `timeout` or was aborted. |
| `NETWORK_ERROR` | The request failed before a response was received (offline, DNS, CORS, etc). |
| `HTTP_ERROR` / server-provided code | The API responded with a non-2xx status. Check `status` (403 indicates an access problem, 429 indicates a usage limit). |
| `BAD_RESPONSE` | The server responded but the body wasn't valid JSON. |

```js
try {
  await client.lookup('8.8.8.8');
} catch (err) {
  if (err.code === 'TIMEOUT') {
    // retry later, show a "slow connection" message, etc.
  } else if (err.status === 403) {
    // check token and access restrictions — surface a config error, don't retry
  }
  console.error(err.code);
}
```

---

## Performance notes

- **Caching** avoids re-querying the same IP within the TTL window — handy for pages that look up the same visitor repeatedly, or dashboards re-rendering a list of known IPs.
- **De-duplication**: if your UI fires `lookup('1.2.3.4')` from three components in the same tick, only one network request goes out; all three get the same result.
- **Rate limiting** is a courtesy limiter on the *client* side — it smooths bursts (e.g. rendering a table of 200 rows) so you don't blow through your plan's requests/second in a single frame. It does not talk to IPFly's servers to discover your actual plan limits.
- **Retries** only apply to transient failures (network errors, timeouts, `5xx`). A 4xx response fails fast since retrying won't fix a bad token or a private IP.

---

## Express example

Create the client once on your server. Configure trusted proxies for your deployment and protect the route with your application's rate limits.

```js
const { createClient } = require('ipfly');
const client = createClient({ token: process.env.IPFLY_TOKEN });

app.get('/api/country', async (req, res) => {
  if (!req.ip) return res.sendStatus(400);
  try {
    const data = await client.lookup(req.ip);
    res.json({ country: data.country_code2 ?? null });
  } catch {
    res.status(502).json({ country: null });
  }
});
```

For a browser banner, fetch `/api/country` and set `textContent` using the result. The token stays on the server. A browser SDK bundle can still expose its configuration through network requests.

## License

[MIT](LICENSE)
