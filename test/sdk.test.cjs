const test = require('node:test');
const assert = require('node:assert/strict');
const sdk = require('..');

function client(fetch) {
  return sdk.createClient({ token: 'unit-test', fetch, retries: 0 });
}

test('the API version matches the package', () => {
  assert.equal(sdk.VERSION, require('../package.json').version);
  assert.throws(() => sdk.createClient({}), { code: 'MISSING_TOKEN' });
});

test('identical concurrent requests share one fetch and cache the result', async () => {
  let hits = 0;
  const api = client(async url => {
    ++hits;
    const u = new URL(url);
    assert.equal(u.origin + u.pathname, 'https://ipfly.world/api');
    assert.equal(u.searchParams.get('ip'), '8.8.8.8');
    assert.equal(u.searchParams.get('token'), 'unit-test');
    return Response.json({ country_name: 'United States' });
  });
  const lookup = () => api.lookup('8.8.8.8');
  await Promise.all([lookup(), lookup()]);
  assert.equal((await lookup()).country_name, 'United States');
  assert.equal(hits, 1);
  await api.lookup('8.8.8.8', { skipCache: true });
  assert.equal(hits, 2);
  api.clearCache();
  assert.equal(api.cacheStats().size, 0);
});

test('mixed batch preserves order and handles errors independently', async () => {
  const api = client(async url => Response.json({ ip: new URL(url).searchParams.get('ip') }));
  const ips = ['1.1.1.1', 'invalid', '2606:4700:4700::1111'];
  const result = await api.batchLookup(ips, { concurrency: 2 });
  assert.deepEqual(result.map(r => r.ip), ips);
  assert.equal(result[0].data.ip, ips[0]);
  assert.equal(result[1].error.code, 'INVALID_IP');
  assert.equal(result[2].data.ip, ips[2]);
});

test('self lookup omits ip and reports HTTP failures', async () => {
  const api = client(async url => {
    assert.equal(new URL(url).searchParams.has('ip'), false);
    return Response.json({ message: 'Forbidden' }, { status: 403 });
  });
  await assert.rejects(api.lookupSelf(), { status: 403, code: 'HTTP_ERROR' });
});
