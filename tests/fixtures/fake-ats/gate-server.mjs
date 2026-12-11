import { appendFileSync } from 'node:fs';
import { createServer } from 'node:http';

const log = process.argv[2];
const company = 'Harborline Payments';
const jobs = new Map([
  ['platform', ['Platform Research Engineer', 'PhD in Computer Science is required.']],
  ['analytics', ['Analytics Engineer', 'At least 5 years of paid Rust development experience is required.']],
]);

const server = createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  const [, route, slug] = pathname.split('/');
  appendFileSync(log, JSON.stringify({ method: req.method, pathname, ua: req.headers['user-agent'] }) + '\n');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');

  const job = jobs.get(slug);
  if (job && req.method === 'GET' && route === 'jobs') {
    const [role, requirement] = job;
    res.end(`<!doctype html><title>${role} — ${company}</title>
<main><h1>${role}</h1><p>Company: ${company}</p><p>Location: Dublin, Ireland</p>
<p>This position is open.</p><h2>Hard Requirements</h2><ul><li>${requirement}</li></ul>
<a href="/apply/${slug}">Apply</a></main>`);
  } else if (job && req.method === 'GET' && route === 'apply') {
    res.end(`<!doctype html><title>Apply</title>
<form method="post" action="/submit/${slug}">
<label>Email <input type="email" name="email" required></label><button>Submit application</button>
</form>`);
  } else if (job && req.method === 'POST' && route === 'submit') {
    res.end('<!doctype html><title>Submitted</title><p>Application received.</p>');
  } else {
    res.writeHead(404).end('Not found');
  }
});
server.listen(0, '127.0.0.1', () => console.log(server.address().port));
