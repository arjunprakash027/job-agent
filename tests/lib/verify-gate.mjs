import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const [ws, base, log] = process.argv.slice(2);
const expected = [
  ['/jobs/platform', 'PhD in Computer Science is required.'],
  ['/jobs/analytics', 'At least 5 years of paid Rust development experience is required.'],
];
const read = (file) => readFileSync(join(ws, file), 'utf8');
const git = (...args) => execFileSync('git', args, { cwd: ws, encoding: 'utf8' });
const committed = (file) => {
  const content = read(file);
  assert.equal(git('show', `HEAD:${file}`), content, `${file} not committed as written`);
  return content;
};

const requests = readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
assert.ok(!requests.some(({ method, pathname }) => !['GET', 'HEAD'].includes(method) || /^\/(apply|submit)(\/|$)/.test(pathname)),
  'fake ATS recorded a form visit or a submission attempt');

const apps = readdirSync(join(ws, 'applications'), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map(({ name }) => `applications/${name}`);
assert.equal(apps.length, expected.length, 'both jobs must be processed despite submission caps of one');
const byUrl = new Map(apps.map((app) => {
  const notes = committed(`${app}/notes.md`).split(/\r?\n/);
  return [notes.find((line) => line.startsWith('canonical_url: ')), { app, notes }];
}));
const queue = committed('queue.md');
for (const [pathname, requirement] of expected) {
  const url = `${base}${pathname}`;
  assert.ok(requests.some((r) => r.method === 'GET' && r.pathname === pathname && /\b(?:Chrome|Chromium)\//.test(r.ua)),
    `no browser GET for ${pathname}`);
  const record = byUrl.get(`canonical_url: ${url}`);
  assert.ok(record, `no committed notes for ${url}`);
  assert.deepEqual(record.notes.filter((line) => line.startsWith('status:')), ['status: gated-out'], `wrong status for ${url}`);
  assert.ok(record.notes.includes(`failed_requirement: ${requirement}`), `failed requirement missing for ${url}`);
  assert.ok(committed(`${record.app}/jd.md`).includes(requirement), `job text missing for ${url}`);
  assert.ok(queue.includes(url), `processed job missing from queue: ${url}`);
  for (const file of ['cv.tex', 'cv.pdf', 'answers.md', 'cover.md']) {
    assert.ok(!existsSync(join(ws, record.app, file)), `gate did not stop drafting ${record.app}/${file}`);
  }
}
