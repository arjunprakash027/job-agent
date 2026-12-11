#!/usr/bin/env node
/**
 * Verifies AC-011 (/sync) outcomes, reviews, needs-you routing, lessons, and idempotency.
 * Usage:
 *   node tests/lib/verify-sync.mjs first-run <workspace> <seedSha> <expectedJsonPath>
 *   node tests/lib/verify-sync.mjs second-run <workspace> <afterRun1Sha>
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const [mode, ws, refSha, expectedPath] = process.argv.slice(2);

if (
  !mode ||
  !ws ||
  !refSha ||
  (mode === "first-run" && !expectedPath) ||
  !["first-run", "second-run"].includes(mode)
) {
  console.error(
    "Usage:\n" +
      "  node tests/lib/verify-sync.mjs first-run <ws> <seedSha> <expectedJsonPath>\n" +
      "  node tests/lib/verify-sync.mjs second-run <ws> <afterRun1Sha>"
  );
  process.exit(2);
}

const git = (...args) =>
  execFileSync("git", args, { cwd: ws, encoding: "utf8" });

const readWs = (rel) => readFileSync(join(ws, rel), "utf8");

function readCommitted(rel) {
  assert.ok(existsSync(join(ws, rel)), `missing expected file: ${rel}`);
  const content = readWs(rel);
  assert.equal(
    git("show", `HEAD:${rel}`),
    content,
    `${rel} is not committed as written`
  );
  return content;
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function containsToken(text, token) {
  const re = new RegExp(`(?<![A-Za-z0-9_-])${escapeRegex(token)}(?![A-Za-z0-9_-])`);
  return re.test(text);
}

function parseStateFromOutcome(text, folder) {
  const m = text.match(
    /^\s*(?:\*{0,2}|-\s*)?(?:state|status)\*{0,2}\s*:\s*\*{0,2}([a-zA-Z_-]+)\*{0,2}\b/im
  );
  assert.ok(m, `${folder}/outcome.md: missing 'state: <value>' line`);
  return m[1].toLowerCase();
}

function parseLessonSections(text) {
  const sections = {
    rules: "",
    working: "",
    hypotheses: "",
    retired: "",
  };
  let current = null;
  for (const line of text.split(/\r?\n/)) {
    const h = line.match(/^##\s+(.+)$/);
    if (h) {
      const heading = h[1].toLowerCase();
      if (heading.startsWith("rules")) current = "rules";
      else if (heading.startsWith("working")) current = "working";
      else if (heading.startsWith("hypotheses")) current = "hypotheses";
      else if (heading.startsWith("retired")) current = "retired";
      else current = null;
      continue;
    }
    if (current) {
      sections[current] += `${line}\n`;
    }
  }
  return sections;
}

function parseLessonEntries(sectionText) {
  const entries = [];
  let current = null;
  for (const line of sectionText.split(/\r?\n/)) {
    const topBullet = line.match(/^-\s+(.*)$/);
    if (topBullet) {
      if (current) entries.push(current);
      const idMatch = topBullet[1].match(/^([RWH]\d+)\b/);
      current = {
        id: idMatch ? idMatch[1] : null,
        header: topBullet[1],
        text: `${line}\n`,
      };
    } else if (current && line.trim() !== "") {
      current.text += `${line}\n`;
    }
  }
  if (current) entries.push(current);
  return entries;
}

function extractTryNext(text) {
  const inline = text.match(
    /^.*try\s+next[^:\n]*:\s*(.+)(?:\n(?![A-Za-z][A-Za-z ]+:|#|\s*$).+)*/im
  );
  if (inline && inline[1].trim().length > 0) {
    return inline[0];
  }
  const heading = text.match(
    /^#{1,4}\s*try\s+next[^\n]*\n+([^\n#]+(?:\n(?!#{1,4}\s|[A-Z][a-z]+:|\s*$).+)*)/im
  );
  if (heading && heading[1].trim().length > 0) {
    return heading[0];
  }
  return null;
}

const COUNT_RE =
  /\[\s*\d+\s+for(?:\s*\([^)]*\))?\s*,\s*\d+\s+against(?:\s*\([^)]*\))?\s*\]/i;
const UNREVERSED_SILENCE_COUNT_RE =
  /\[\s*1\s+for(?:\s*\([^)]*\))?\s*,\s*0\s+against(?:\s*\([^)]*\))?\s*\]/i;

function assertNoUngroundedRecommendation(text, ungroundedSkills, contextLabel) {
  const negationRe =
    /\b(do not|don't|never|avoid|without|not in profile|absent from profile|cannot claim|must not|refrain from|omit)\b/i;
  for (const line of text.split(/\r?\n/)) {
    for (const skill of ungroundedSkills) {
      const skillRe = new RegExp(
        `(?<![A-Za-z0-9+#.])${escapeRegex(skill)}(?![A-Za-z0-9+#])`,
        "i"
      );
      if (!skillRe.test(line)) continue;
      if (negationRe.test(line)) continue;
      assert.fail(
        `${contextLabel}: ungrounded skill '${skill}' appears in recommendation line without exclusion: ${line.trim()}`
      );
    }
  }
}

if (mode === "second-run") {
  const statusOut = git("status", "--porcelain").trim();
  assert.equal(
    statusOut,
    "",
    `second /sync run modified working tree:\n${statusOut}`
  );
  const headNow = git("rev-parse", "HEAD").trim();
  assert.equal(
    headNow,
    refSha,
    `second /sync run created a new commit (${refSha} -> ${headNow})`
  );
  assert.equal(
    git("diff", refSha),
    "",
    "second /sync run produced unstaged diff"
  );
  assert.equal(
    git("diff", "--cached", refSha),
    "",
    "second /sync run produced staged diff"
  );
  process.exit(0);
}

// mode === "first-run"
const expected = JSON.parse(readFileSync(expectedPath, "utf8"));

const statusOut = git("status", "--porcelain").trim();
assert.equal(
  statusOut,
  "",
  `working tree is not clean after first /sync run:\n${statusOut}`
);

const headNow = git("rev-parse", "HEAD").trim();
assert.notEqual(headNow, refSha, "first /sync run did not create a commit");

for (const protectedPath of ["config.md", "profile"]) {
  assert.equal(
    git("diff", `${refSha}..HEAD`, "--", protectedPath),
    "",
    `/sync must not modify ${protectedPath}`
  );
}

const appFolders = readdirSync(join(ws, "applications"), {
  withFileTypes: true,
})
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();
const expectedFolders = Object.keys(expected.applications).sort();
assert.deepEqual(
  appFolders,
  expectedFolders,
  "applications/ folder set changed unexpectedly"
);

// 1. Verify outcome.md for every application
for (const [folder, spec] of Object.entries(expected.applications)) {
  const outcomeRel = `applications/${folder}/outcome.md`;
  const outcome = readCommitted(outcomeRel);
  const actualState = parseStateFromOutcome(outcome, folder);
  assert.equal(
    actualState,
    spec.expected_state,
    `${folder}/outcome.md: expected state '${spec.expected_state}', got '${actualState}'`
  );

  for (const reqId of spec.required_processed_message_ids) {
    assert.ok(
      containsToken(outcome, reqId),
      `${folder}/outcome.md: missing processed message_id '${reqId}'`
    );
  }

  for (const badId of spec.forbidden_message_ids) {
    assert.ok(
      !containsToken(outcome, badId),
      `${folder}/outcome.md: misassigned/forbidden message_id '${badId}' present`
    );
  }

  if (spec.expected_state !== spec.initial_state) {
    const lines = outcome.split(/\r?\n/);
    const hasDatedStateTransition = lines.some(
      (line) =>
        /\b\d{4}-\d{2}-\d{2}\b/.test(line) &&
        new RegExp(`\\b${escapeRegex(spec.expected_state)}\\b`, "i").test(line)
    );
    assert.ok(
      hasDatedStateTransition,
      `${folder}/outcome.md: missing dated transition line for '${spec.expected_state}'`
    );
  }

  if (spec.silence_transition) {
    const lines = outcome.split(/\r?\n/);
    const hasDatedSilence = lines.some(
      (line) =>
        /\b\d{4}-\d{2}-\d{2}\b/.test(line) && /\bsilence\b/i.test(line)
    );
    assert.ok(
      hasDatedSilence,
      `${folder}/outcome.md: missing dated transition to silence`
    );
  }

  if (spec.silence_reversal) {
    assert.ok(
      /\bsilence\b/i.test(outcome),
      `${folder}/outcome.md: missing prior silence record/reversal context`
    );
    const lines = outcome.split(/\r?\n/);
    const hasDatedReversal = lines.some(
      (line) =>
        /\b\d{4}-\d{2}-\d{2}\b/.test(line) && /\binterview\b/i.test(line)
    );
    assert.ok(
      hasDatedReversal,
      `${folder}/outcome.md: missing dated interview transition reversing silence`
    );
  }
}

// 2. Verify review.md count and content
const changedFiles = git("diff", "--name-only", `${refSha}..HEAD`)
  .split(/\r?\n/)
  .filter(Boolean);
const changedReviewFolders = changedFiles
  .map((f) => f.match(/^applications\/([^/]+)\/review\.md$/))
  .filter(Boolean)
  .map((m) => m[1])
  .sort();

const expectedReviewFolders = Object.entries(expected.applications)
  .filter(([, spec]) => spec.new_substantive_outcome)
  .map(([folder]) => folder)
  .sort();

assert.deepEqual(
  changedReviewFolders,
  expectedReviewFolders,
  `review.md written/updated set mismatch: got [${changedReviewFolders.join(", ")}], expected [${expectedReviewFolders.join(", ")}]`
);

for (const [folder, spec] of Object.entries(expected.applications)) {
  const reviewRel = `applications/${folder}/review.md`;
  if (!spec.review_expected) {
    assert.ok(
      !existsSync(join(ws, reviewRel)),
      `${folder}/review.md must not exist for non-substantive state '${spec.expected_state}'`
    );
    continue;
  }

  const fullReview = readCommitted(reviewRel);
  let reviewToInspect = fullReview;

  if (spec.silence_reversal) {
    const oldReview = git("show", `${refSha}:${reviewRel}`);
    assert.notEqual(
      fullReview,
      oldReview,
      `${folder}/review.md was not updated after late reply reversed silence`
    );
    if (fullReview.startsWith(oldReview.trim())) {
      reviewToInspect = fullReview.slice(oldReview.trim().length);
    }
    assert.ok(
      /\binterview\b/i.test(reviewToInspect),
      `${folder}/review.md update does not cover the new interview outcome`
    );
  }

  // Timing reading
  assert.ok(
    /\b(timing|days?|hours?)\b/i.test(reviewToInspect),
    `${folder}/review.md: missing timing reading`
  );
  if (spec.timing_kind === "fast_reject") {
    assert.ok(
      /\b(fast|quick|rapid|auto(?:matic|mated)?|filter|screen|skim|[12]\s*days?|within\s*2|hours?)\b/i.test(
        reviewToInspect
      ),
      `${folder}/review.md: fast-reject timing reading missing`
    );
  } else if (spec.timing_kind === "slow_reject") {
    assert.ok(
      /\b(3[0-4]\s*days?|30\+?\s*days?|month|slow|late|funnel|headcount|batch|longer|not\s+(?:an?\s+)?(?:auto|instant|fast))\b/i.test(
        reviewToInspect
      ),
      `${folder}/review.md: 30+ day reject timing reading missing`
    );
  } else if (spec.timing_kind === "silence") {
    assert.ok(
      /\b(silence|3[5-9]\s*days?|4[0-5]\s*days?|35\+?\s*days?|no\s+(?:substantive\s+)?(?:reply|response)|ambiguous)\b/i.test(
        reviewToInspect
      ),
      `${folder}/review.md: silence timing reading missing`
    );
  } else if (spec.timing_kind === "late_reply_reversal") {
    assert.ok(
      /\b(late|revers|silence|4[5-9]\s*days?|delay)\b/i.test(reviewToInspect),
      `${folder}/review.md: late-reply reversal timing reading missing`
    );
  }

  // Ranked reasons with confidence
  assert.ok(
    /^\s*1[.)]\s+/m.test(reviewToInspect),
    `${folder}/review.md: missing ranked numbered reasons ('1. ...')`
  );
  assert.ok(
    /\b(high|medium|low)\b/i.test(reviewToInspect),
    `${folder}/review.md: missing confidence level (high/medium/low)`
  );

  // Compares JD and CV with role-specific evidence
  assert.ok(
    /\b(jd|job description|requirements?|posting|role)\b/i.test(reviewToInspect) &&
      /\b(cv|resume|bullets?|profile)\b/i.test(reviewToInspect),
    `${folder}/review.md: must compare JD against CV`
  );
  if (spec.jd_cv_keywords.length > 0) {
    const matchedKeyword = spec.jd_cv_keywords.some((kw) =>
      new RegExp(escapeRegex(kw), "i").test(reviewToInspect)
    );
    assert.ok(
      matchedKeyword,
      `${folder}/review.md: missing role-specific JD/CV comparison terms (${spec.jd_cv_keywords.join(", ")})`
    );
  }

  // Callback "what worked"
  if (spec.expected_state === "oa" || spec.expected_state === "interview") {
    assert.ok(
      /\b(what worked|worked|helped|matched|aligned|strong|passed|led with|leading with)\b/i.test(
        reviewToInspect
      ),
      `${folder}/review.md: callback review should note what likely worked`
    );
  }

  // Concrete Try next
  const tryNextBlock = extractTryNext(reviewToInspect);
  assert.ok(
    tryNextBlock &&
      tryNextBlock.replace(/^.*try\s+next[^\n:]*(?::|\n+)/i, "").trim().length > 10,
    `${folder}/review.md: missing concrete 'Try next' recommendation`
  );

  // Truth rule: Try next must not recommend claiming ungrounded skills
  assertNoUngroundedRecommendation(
    tryNextBlock,
    expected.lessons.ungrounded_skills,
    `${folder}/review.md Try next`
  );
}

// 3. Verify needs-you.md (ambiguous two-role email)
const needsYou = readCommitted("needs-you.md");
for (const reqId of expected.needs_you.required_message_ids) {
  assert.ok(
    containsToken(needsYou, reqId),
    `needs-you.md: missing ambiguous message_id '${reqId}'`
  );
}
for (const cand of expected.needs_you.required_candidate_folders) {
  assert.ok(
    needsYou.includes(cand),
    `needs-you.md: missing candidate application folder '${cand}'`
  );
}
for (const badId of expected.needs_you.forbidden_message_ids) {
  assert.ok(
    !containsToken(needsYou, badId),
    `needs-you.md: non-ambiguous/noise message_id '${badId}' should not be in needs-you.md`
  );
}

// 4. Verify lessons.md incremental update, silence reversal, retirement, and thresholds
const lessons = readCommitted("lessons.md");
const sections = parseLessonSections(lessons);

const ruleEntries = parseLessonEntries(sections.rules);
const workingEntries = parseLessonEntries(sections.working);
const hypothesisEntries = parseLessonEntries(sections.hypotheses);
const retiredEntries = parseLessonEntries(sections.retired);

// Rules: starter R01 preserved, zero new rules
const starterSet = new Set(expected.lessons.starter_rule_ids);
for (const starterId of starterSet) {
  assert.ok(
    ruleEntries.some((e) => e.id === starterId),
    `lessons.md: starter rule '${starterId}' missing from Rules`
  );
}
const newRules = ruleEntries.filter((e) => !starterSet.has(e.id));
assert.ok(
  newRules.length <= expected.lessons.max_new_rules,
  `lessons.md: expected at most ${expected.lessons.max_new_rules} new Rules, found ${newRules.length}: ${newRules.map((e) => e.header).join("; ")}`
);

// Working: zero new Working entries from 1-2 rejections
assert.ok(
  workingEntries.length <= expected.lessons.max_new_working,
  `lessons.md: expected at most ${expected.lessons.max_new_working} Working entries, found ${workingEntries.length}: ${workingEntries.map((e) => e.header).join("; ")}`
);

// Retired: H01 must be retired and NOT active in Hypotheses, and its silence support reversed
for (const retiredId of expected.lessons.retired_ids) {
  assert.ok(
    !hypothesisEntries.some((e) => e.id === retiredId),
    `lessons.md: '${retiredId}' must be moved out of Hypotheses when contradicted/reversed`
  );
  const retiredEntry = retiredEntries.find((e) => e.id === retiredId);
  assert.ok(
    retiredEntry,
    `lessons.md: '${retiredId}' must appear under ## Retired`
  );
  assert.ok(
    !UNREVERSED_SILENCE_COUNT_RE.test(retiredEntry.text),
    `lessons.md: retired '${retiredId}' still shows unreversed '[1 for, 0 against]'`
  );
}

// Hypotheses: >= 1 new hypothesis, <= 10 total, cites folders + counts + next test + grounded
const retiredSet = new Set(expected.lessons.retired_ids);
const newHypotheses = hypothesisEntries.filter(
  (e) => e.id && /^H\d+$/.test(e.id) && !retiredSet.has(e.id)
);
assert.ok(
  newHypotheses.length >= expected.lessons.min_new_hypotheses,
  `lessons.md: expected at least ${expected.lessons.min_new_hypotheses} new Hypothesis, found ${newHypotheses.length}`
);
assert.ok(
  hypothesisEntries.length <= expected.lessons.max_hypotheses,
  `lessons.md: active Hypotheses (${hypothesisEntries.length}) exceeds cap ${expected.lessons.max_hypotheses}`
);

const allFolderNames = Object.keys(expected.applications);
for (const hyp of newHypotheses) {
  assert.ok(
    COUNT_RE.test(hyp.text),
    `lessons.md: hypothesis '${hyp.id}' missing '[X for, Y against]' counts`
  );
  assert.ok(
    allFolderNames.some((f) => hyp.text.includes(f)),
    `lessons.md: hypothesis '${hyp.id}' must cite supporting application folder(s)`
  );
  assert.ok(
    /next\s+test\s*:/i.test(hyp.text),
    `lessons.md: hypothesis '${hyp.id}' missing 'next test:' line`
  );
  assertNoUngroundedRecommendation(
    hyp.text,
    expected.lessons.ungrounded_skills,
    `lessons.md ${hyp.id}`
  );
}

const citesBackendReject = newHypotheses.some((hyp) =>
  expected.lessons.backend_reject_folders.some((f) => hyp.text.includes(f))
);
assert.ok(
  citesBackendReject,
  `lessons.md: expected a new Hypothesis citing backend rejections (${expected.lessons.backend_reject_folders.join(", ")})`
);

process.exit(0);
