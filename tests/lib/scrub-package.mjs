#!/usr/bin/env node
// scrub-package.mjs — privacy scrub check for a staged job-agent package.
//
// Usage:
//   node tests/lib/scrub-package.mjs <directory>
//   node tests/lib/scrub-package.mjs --self-test
//
// Recursively scans regular text files (including dotfiles) in a staged
// package. Skips only the exact scrubbed example paths
// examples/arjun-cv.tex and examples/arjun-cv.pdf. Prints path, line and
// category only — never the matched value.
//
// Exit codes: 0 = clean nonempty scan, 1 = finding, 2 = input/read error.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const SKIP_PATHS = new Set(['examples/arjun-cv.tex', 'examples/arjun-cv.pdf']);

// --- detection patterns -----------------------------------------------------

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// Phone-like: +, spaces, dashes, dots, parentheses. ISO dates are masked out
// before matching so 2026-12-20 is not read as a phone number.
const PHONE_RE = /(?:\+\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\b\d{3}\b)[\s.-]\d{3}[\s.-]\d{4}(?!\d)/g;
const ISO_DATE_RE = /\b\d{4}-\d{2}-\d{2}\b/g;
const NOTION_HEX_RE = /\b[0-9a-f]{32}\b/gi;
const NOTION_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
// ClickUp task/space IDs inside clickup.com URLs only.
const CLICKUP_URL_RE = /clickup\.com\/(?:[ab]|t|p)\/[a-z0-9]{6,}/gi;
// ClickUp IDs in labeled fields, e.g. "ClickUp task id: 86b3g2c1r".
const CLICKUP_LABEL_RE = /\b(?:clickup\s+)?(?:task|space)(?:\s*id|\s*#)\s*[:=]\s*([a-z0-9-]{5,})\b/gi;
// Intercom internal hosts/links: any intercom host other than the public
// www/marketing pages, plus *.intercom.io admin-style hosts.
const INTERCOM_HOST_RE = /https?:\/\/(?:[a-z0-9-]+\.)*(?:intercom\.io|intercom\.com)(?:\/[^\s)"']*)?/gi;
// Explicitly labeled internal project, ticket or codename values.
const INTERNAL_LABEL_RE =
  /\b(?:internal\s+(?:project|ticket|codename)|project\s+codename|ticket(?:\s*id)?|codename)\s*(?:id|number|#|name)?\s*[:=]\s*[a-z0-9][a-z0-9_.-]*/gi;

const PLACEHOLDER_EMAIL = 'email@example.com';

function isBinary(buf) {
  const head = buf.subarray(0, 8192);
  return head.includes(0);
}

function clickupLabelValueIsId(value) {
  // ClickUp IDs mix letters and digits; reject plain numbers/words.
  return value.length >= 5 && /[a-z]/i.test(value) && /\d/.test(value);
}

function intercomHostIsInternal(url) {
  const m = url.match(/https?:\/\/([^\/\s)"']+)/i);
  if (!m) return false;
  const host = m[1].toLowerCase();
  if (host === 'intercom.com' || host === 'intercom.io') return false; // public root
  if (host === 'www.intercom.com') return false; // public marketing
  return true; // app., admin., api., *.intercom.io, etc.
}

/**
 * Scan one file. Returns [{line, category}]. Throws on read errors.
 * @param {string} absPath absolute file path
 * @param {string} relPath package-relative path (posix separators)
 */
function scanFile(absPath, relPath) {
  const buf = fs.readFileSync(absPath);
  if (isBinary(buf)) return [{ line: 0, category: 'binary-file' }];
  const text = buf.toString('utf8');
  const findings = [];
  const isTemplate = path.basename(relPath) === 'template.tex';

  text.split('\n').forEach((rawLine, i) => {
    const line = i + 1;
    const add = (category) => findings.push({ line, category });

    // Emails (placeholder exception only in template.tex).
    const lineNoNewline = rawLine;
    for (const m of lineNoNewline.matchAll(EMAIL_RE)) {
      if (isTemplate && m[0] === PLACEHOLDER_EMAIL) continue;
      add('email');
      break; // one finding per line per category is enough
    }

    // Phones (mask ISO dates first).
    const masked = lineNoNewline.replace(ISO_DATE_RE, (d) => ' '.repeat(d.length));
    if (PHONE_RE.test(masked)) add('phone');

    // Notion page IDs.
    if (NOTION_HEX_RE.test(lineNoNewline) || NOTION_UUID_RE.test(lineNoNewline)) add('notion-id');

    // ClickUp IDs in URLs or labeled fields.
    if (CLICKUP_URL_RE.test(lineNoNewline)) add('clickup-id');
    else {
      for (const m of lineNoNewline.matchAll(CLICKUP_LABEL_RE)) {
        if (clickupLabelValueIsId(m[1])) {
          add('clickup-id');
          break;
        }
      }
    }

    // Intercom internal hosts/links.
    for (const m of lineNoNewline.matchAll(INTERCOM_HOST_RE)) {
      if (intercomHostIsInternal(m[0])) {
        add('intercom-internal');
        break;
      }
    }

    // Explicitly labeled internal project/ticket/codename values.
    if (INTERNAL_LABEL_RE.test(lineNoNewline)) add('internal-value');
  });

  return findings;
}

/**
 * Recursively scan a directory. Returns {findings: [{path, line, category}], scanned: number}.
 * Throws on input/read errors (caller maps to exit 2).
 */
export function scanDirectory(root) {
  const stat = fs.lstatSync(root);
  if (!stat.isDirectory()) throw new Error(`not a directory: ${root}`);

  const findings = [];
  let scanned = 0;

  (function walk(dir, rel) {
    const entries = fs.readdirSync(dir).sort();
    for (const name of entries) {
      const abs = path.join(dir, name);
      const relPath = rel ? `${rel}/${name}` : name;
      const lst = fs.lstatSync(abs);
      if (lst.isSymbolicLink()) {
        findings.push({ path: relPath, line: 0, category: 'symlink' });
        continue;
      }
      if (lst.isDirectory()) {
        walk(abs, relPath);
        continue;
      }
      if (!lst.isFile()) continue;
      if (SKIP_PATHS.has(relPath)) continue;
      scanned += 1;
      for (const f of scanFile(abs, relPath)) {
        findings.push({ path: relPath, line: f.line, category: f.category });
      }
    }
  })(root, '');

  return { findings, scanned };
}

// --- CLI ---------------------------------------------------------------------

function main(argv) {
  if (argv.length === 1 && (argv[0] === '--self-test' || argv[0] === 'self-test')) {
    return runSelfTest() ? 0 : 1;
  }
  if (argv.length !== 1) {
    console.error('usage: node tests/lib/scrub-package.mjs <directory|--self-test>');
    return 2;
  }
  let result;
  try {
    result = scanDirectory(argv[0]);
  } catch (err) {
    console.error(`scrub-package: input error: ${err.message}`);
    return 2;
  }
  if (result.scanned === 0) {
    console.error('scrub-package: scan was empty (no files scanned); refusing to pass');
    return 2;
  }
  if (result.findings.length > 0) {
    for (const f of result.findings) {
      console.error(`${f.path}:${f.line}: ${f.category}`);
    }
    console.error(`scrub-package: ${result.findings.length} finding(s)`);
    return 1;
  }
  console.log(`scrub-package: clean (${result.scanned} file(s) scanned)`);
  return 0;
}

// --- self test ---------------------------------------------------------------

function runSelfTest() {
  const script = process.argv[1];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scrub-selftest-'));
  let failures = 0;

  const write = (rel, content) => {
    const abs = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
    return abs;
  };

  const scan = (dir) => {
    const r = spawnSync(process.execPath, [script, dir], { encoding: 'utf8' });
    return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
  };

  const check = (label, cond) => {
    if (!cond) {
      failures += 1;
      console.error(`SELF-TEST FAIL: ${label}`);
    } else {
      console.log(`self-test ok: ${label}`);
    }
  };

  try {
    // Clean control: generic vendor names, a date, template placeholder,
    // privacy prose, and the skipped example path with a fake phone.
    const clean = path.join(tmp, 'clean');
    write('clean/template.tex', '% \\small Location \\textbar{} email@example.com \\textbar{} github.com/username\n');
    write('clean/notes.md', 'Generic vendors like Acme Corp, Globex and Initech appear in JDs.\nRetired 2026-12-20 after two callbacks.\nThis package contains no personal data.\n');
    write('clean/examples/arjun-cv.tex', '% scrubbed example: call +1 (555) 010-1111 or fake.person@example.org\n');
    write('clean/.hidden.md', 'A dotfile with generic prose only.\n');
    let r = scan(clean);
    check('clean control passes', r.code === 0 && !/finding/.test(r.out));

    // Isolated positive controls, one per category, fictional values only.
    const positives = [
      {
        name: 'email',
        file: 'contact.md',
        content: 'Reach me at fake.applicant@example.net for details.\n',
        secret: 'fake.applicant@example.net',
      },
      {
        name: 'phone',
        file: 'contact.md',
        content: 'Call +1 (555) 010-9999 or 555.010.8888.\n',
        secret: '(555) 010-9999',
      },
      {
        name: 'notion-id',
        file: 'links.md',
        content: 'Spec page: 0f1e2d3c4b5a69788796a5b4c3d2e1f0 and 12345678-1234-4123-8123-456789abcdef\n',
        secret: '0f1e2d3c4b5a69788796a5b4c3d2e1f0',
      },
      {
        name: 'clickup-id',
        file: 'tasks.md',
        content: 'Board: https://app.clickup.com/t/abc123def4 and ClickUp task id: 86b3g2c1r\n',
        secret: 'abc123def4',
      },
      {
        name: 'intercom-internal',
        file: 'links.md',
        content: 'Admin panel: https://admin.intercom.io/settings/team\n',
        secret: 'admin.intercom.io/settings',
      },
      {
        name: 'internal-value',
        file: 'notes.md',
        content: 'internal project: Falcon\n ticket: INT-4242\ncodename: Bluebird\n',
        secret: 'Falcon',
      },
      {
        name: 'binary-file',
        binary: 'blob.bin',
      },
      {
        name: 'symlink',
        symlink: { link: 'alias.md', target: 'real.md' },
      },
    ];

    for (const p of positives) {
      const dir = path.join(tmp, `pos-${p.name}`);
      fs.mkdirSync(dir, { recursive: true });
      if (p.binary) {
        fs.writeFileSync(path.join(dir, p.binary), Buffer.from([0x4d, 0x5a, 0x00, 0x01, 0x02]));
        fs.writeFileSync(path.join(dir, 'real.md'), 'ok\n');
      } else if (p.symlink) {
        fs.writeFileSync(path.join(dir, p.symlink.target), 'ok\n');
        fs.symlinkSync(p.symlink.target, path.join(dir, p.symlink.link));
      } else {
        fs.writeFileSync(path.join(dir, p.file), p.content);
      }
      r = scan(dir);
      check(`${p.name} positive is caught`, r.code === 1 && r.out.includes(p.name));
      if (p.secret) {
        check(`${p.name} positive never prints the value`, !r.out.includes(p.secret));
      }
    }

    // Negative test: the placeholder email outside template.tex is caught.
    const neg = path.join(tmp, 'neg-placeholder');
    write('neg-placeholder/other.md', 'Contact email@example.com for the fixture.\n');
    r = scan(neg);
    check('email@example.com outside template.tex is caught', r.code === 1 && r.out.includes('email'));

    // Input error: missing directory exits 2.
    r = scan(path.join(tmp, 'does-not-exist'));
    check('missing directory exits 2', r.code === 2);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  if (failures > 0) {
    console.error(`SELF-TEST FAILED: ${failures} check(s)`);
    return false;
  }
  console.log('SELF-TEST PASSED');
  return true;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) process.exitCode = main(process.argv.slice(2));
export { main };