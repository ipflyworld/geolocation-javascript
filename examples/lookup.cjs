const { createClient } = require('..');

const client = createClient({ token: process.env.IPFLY_TOKEN });
const ip = process.argv[2] || '8.8.8.8';

client.lookup(ip)
  .then(result => console.log(result.country_code2 || 'Unknown'))
  .catch(error => {
    console.error('IPFly lookup failed', error.status ?? error.code);
    process.exitCode = 1;
  });
