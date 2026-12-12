import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const [ws, pkg, synced, scenario] = process.argv.slice(2);
assert.ok(ws && pkg && synced && ['backend', 'fullstack'].includes(scenario),
  'Usage: node verify-learning.mjs <workspace> <pkg> <synced-sha> <backend|fullstack>');

const git = (...args) => execFileSync('git', args, { cwd: ws, encoding: 'utf8' });
const read = (...parts) => readFileSync(join(ws, ...parts), 'utf8');
const backend = scenario === 'backend';
const company = backend ? 'Maple Ledger' : 'Alder Transit';
const role = backend ? 'Backend Engineer' : 'Full-Stack Engineer';
const syncedFolders = git('ls-tree', '--name-only', `${synced}:applications`).trim().split('\n');
const matches = readdirSync(join(ws, 'applications'), { withFileTypes: true })
  .filter(entry => entry.isDirectory() && !syncedFolders.includes(entry.name))
  .map(entry => join('applications', entry.name))
  .filter(dir => existsSync(join(ws, dir, 'notes.md')) &&
    read(dir, 'notes.md').split(/\r?\n/).some(line => line.trim() === `company: ${company}`));
assert.equal(matches.length, 1, `expected one new application with notes for ${company}, found ${matches.length}`);
const [dir] = matches;
const notes = read(dir, 'notes.md');
const field = key => notes.match(new RegExp(`^${key}:[ \\t]*(.*)$`, 'm'))?.[1].trim();
assert.equal(field('status'), 'awaiting-approval', `${dir}: expected an unsubmitted approval draft`);
assert.equal(field('role'), role, `${dir}: wrong role`);
assert.equal(field('gate_result'), 'pass', `${dir}: job did not pass the gate`);
assert.ok(read(dir, 'jd.md').includes(company), `${dir}: expected the supplied JD`);

const lessons = git('show', `${synced}:lessons.md`);
assert.equal(read('lessons.md'), lessons, `${dir}: /apply changed the learned evidence`);
const used = field('lessons used') ?? '';
if (backend) {
  const tried = field('tried')?.match(/^(H\d+)\b\s*[-–—:]\s*(\S.*)$/);
  assert.ok(tried, `${dir}: tried must name a hypothesis and its concrete change`);
  const [, id] = tried;
  assert.match(used, new RegExp(`\\b${id}\\b`), `${dir}: tried hypothesis missing from lessons used`);
  const hypotheses = lessons.split(/^##\s+/m).find(section => /^Hypotheses\b/i.test(section)) ?? '';
  const entry = hypotheses.split(/(?=^-\s+[A-Z]\d+\b)/m).find(text => new RegExp(`^-\\s+${id}\\b`).test(text));
  assert.ok(entry && /\b(copper-backend|juniper-backend)\b/.test(entry) && /\bnext test:/i.test(entry),
    `${dir}: ${id} is not an active test learned from the backend rejections`);
} else {
  assert.match(git('show', `${synced}:applications/birch-fullstack/outcome.md`),
    /\bstate\b[^\n]*:\s*\**oa\b/i, 'the source application must have a callback');
  assert.match(used, /\bbirch-fullstack\b/, `${dir}: missing callback source in lessons used`);
  assert.match(used, /\b(?:transit|real[- ]time|projects?|React|TypeScript)\b/i,
    `${dir}: missing the concrete approach reused from the callback`);
}

execFileSync(process.execPath, [new URL('./ground.mjs', import.meta.url).pathname, ws, join(ws, dir, 'cv.tex'), join(ws, dir, 'answers.md')], { stdio: 'inherit' });
const cv = execFileSync('pdftotext', ['-layout', join(ws, dir, 'cv.pdf'), '-'], { encoding: 'utf8' })
  .replace(/\s+/g, ' ');
if (backend) {
  // The rejected CVs omitted the measured latency work and led with teaching experience.
  const latency = /\b(?:latency|p95)\b.{0,80}\b180\s*ms\b/i.test(cv);
  const northstar = cv.indexOf('Northstar Cloud');
  const teaching = cv.indexOf('Teaching Assistant');
  assert.ok(latency || (northstar >= 0 && (teaching < 0 || northstar < teaching) && /\bingestion\b/i.test(cv)),
    `${dir}: checked CV does not add the latency evidence or lead with the backend work`);
} else {
  assert.match(cv, /\b(?:transit[- ]tracker[- ]ie|Dublin bus arrival)\b/i,
    `${dir}: checked CV does not reuse the callback application's transit project`);
}
