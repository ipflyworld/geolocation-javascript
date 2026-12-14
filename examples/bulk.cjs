const token = process.env.IPFLY_TOKEN;
if (!token) throw new Error('Set IPFLY_TOKEN');

async function report() {
  const url = new URL('https://ipfly.world/api');
  url.search = new URLSearchParams({
    token, bulk: 'true', format: 'array', fields: 'ip,country_code2', meta: 'true'
  });
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ips: ['8.8.8.8', '2001:4860:4860::8888'] }),
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw Object.assign(new Error('IPFly request failed'), { status: response.status });
  const batch = await response.json();
  for (const row of batch.results) {
    console.log(row.ip, row.error ? 'Lookup failed' : row.country_code2 || 'Unknown');
  }
}

report().catch(error => {
  console.error('Bulk lookup failed', error.status ?? error.name);
  process.exitCode = 1;
});
