#!/usr/bin/env node
/**
 * Seeds a temporary private git workspace for AC-011 (/sync) tests.
 * Usage: node tests/lib/seed-sync.mjs <workspace> <pkg> <mailboxOutPath> <fixturesMailDir>
 */

import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const [ws, pkg, mailboxOutPath, fixturesMailDir] = process.argv.slice(2);
if (!ws || !pkg || !mailboxOutPath || !fixturesMailDir) {
  console.error(
    "Usage: node tests/lib/seed-sync.mjs <workspace> <pkg> <mailboxOutPath> <fixturesMailDir>"
  );
  process.exit(2);
}

const appsFixture = JSON.parse(
  readFileSync(join(fixturesMailDir, "applications.json"), "utf8")
);
const mailboxFixture = JSON.parse(
  readFileSync(join(fixturesMailDir, "mailbox.json"), "utf8")
);

function parseUtcDate(yyyyMmDd) {
  const [y, m, d] = yyyyMmDd.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

function todayUtcDateString() {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, "0");
  const d = String(now.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

const MS_PER_DAY = 86_400_000;
const deltaDays = Math.round(
  (parseUtcDate(todayUtcDateString()) - parseUtcDate(appsFixture.reference_date)) /
    MS_PER_DAY
);

function shiftDateOnly(dateStr) {
  if (!deltaDays) return dateStr;
  const shifted = new Date(parseUtcDate(dateStr) + deltaDays * MS_PER_DAY);
  return shifted.toISOString().slice(0, 10);
}

function shiftIsoTimestamp(isoStr) {
  if (!deltaDays) return isoStr;
  const shifted = new Date(Date.parse(isoStr) + deltaDays * MS_PER_DAY);
  return shifted.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function renderCvTex(variant) {
  const header = `% PAGES: 1
\\documentclass[a4paper,11pt]{article}
\\usepackage[empty]{fullpage}
\\usepackage[hidelinks]{hyperref}
\\begin{document}
\\begin{center}
  \\textbf{\\Huge Maya Lin} \\\\
  \\small Dublin, Ireland \\textbar{} maya.lin.test@example.com \\textbar{} github.com/mayalin-dev
\\end{center}
`;

  const education = `\\section{Education}
\\textbf{Trinity College Dublin} --- Dublin, Ireland \\\\
B.Sc. Computer Science (Sep 2020 -- May 2024) \\\\
First Class Honours (3.9/4.0 GPA)
`;

  const northstarIngest = `\\item Built a Python and FastAPI internal metrics ingestion service handling 1,200 requests per second backed by PostgreSQL and Redis.`;
  const northstarIndex = `\\item Reduced API p95 latency from 420 ms to 180 ms by adding composite B-tree indexes and connection pooling.`;
  const northstarCi = `\\item Wrote automated integration tests in pytest and GitHub Actions CI pipelines covering 85\\% of service endpoints.`;

  const tcdTa = `\\textbf{Trinity College Dublin} --- Undergraduate Teaching Assistant (Sep 2022 -- May 2023)
\\begin{itemize}
  \\item Led weekly programming labs for 45 students in Data Structures and Algorithms using Java and Python.
  \\item Automated assignment grading scripts in Python and Bash, reducing grading turnaround time by 50\\%.
\\end{itemize}
`;

  const projectTransit = `\\textbf{transit-tracker-ie} (Oct 2023 -- Dec 2023) --- TypeScript, React, Node.js
\\begin{itemize}
  \\item Built a real-time Dublin bus arrival web app consuming GTFS-RT feeds with 30-second auto-refresh and route filtering.
\\end{itemize}
`;

  const projectLogstream = `\\textbf{logstream-lite} (Jan 2024 -- Apr 2024) --- Python, SQLite, REST API
\\begin{itemize}
  \\item Built a lightweight log aggregation CLI and HTTP server supporting regex filtering and JSON export, indexing 50,000 log lines per second on a single laptop core.
\\end{itemize}
`;

  const skills = `\\section{Technical Skills}
Languages: Python, TypeScript, Java, SQL, Bash \\\\
Frameworks: FastAPI, React, Node.js, pytest \\\\
Databases \\& Tools: PostgreSQL, Redis, SQLite, Docker, Git, GitHub Actions, Linux
\\end{document}
`;

  if (variant === "backend_weak") {
    return `${header}
\\section{Experience}
${tcdTa}
\\textbf{Northstar Cloud} --- Software Engineering Intern (Jun 2023 -- Aug 2023)
\\begin{itemize}
  ${northstarIngest}
\\end{itemize}
\\section{Projects}
${projectTransit}
${education}
${skills}`;
  }

  if (variant === "platform_ci") {
    return `${header}
\\section{Experience}
\\textbf{Northstar Cloud} --- Software Engineering Intern (Jun 2023 -- Aug 2023)
\\begin{itemize}
  ${northstarCi}
  ${northstarIngest}
\\end{itemize}
\\section{Projects}
${projectLogstream}
${education}
${skills}`;
  }

  if (variant === "fullstack") {
    return `${header}
\\section{Projects}
${projectTransit}
${projectLogstream}
\\section{Experience}
\\textbf{Northstar Cloud} --- Software Engineering Intern (Jun 2023 -- Aug 2023)
\\begin{itemize}
  ${northstarIngest}
  ${northstarCi}
\\end{itemize}
${education}
${skills}`;
  }

  if (variant === "data_weak") {
    return `${header}
\\section{Experience}
${tcdTa}
\\textbf{Northstar Cloud} --- Software Engineering Intern (Jun 2023 -- Aug 2023)
\\begin{itemize}
  ${northstarIngest}
\\end{itemize}
\\section{Projects}
${projectTransit}
${education}
${skills}`;
  }

  return `${header}
\\section{Experience}
${tcdTa}
\\textbf{Northstar Cloud} --- Software Engineering Intern (Jun 2023 -- Aug 2023)
\\begin{itemize}
  ${northstarIngest}
  ${northstarIndex}
\\end{itemize}
${education}
${skills}`;
}

function renderOutcomeMd(outcome) {
  const lines = [
    `state: ${outcome.state}`,
    `updated_at: ${shiftDateOnly(outcome.updated_at)}`,
    "transitions:",
  ];
  for (const t of outcome.transitions) {
    lines.push(`- ${shiftDateOnly(t.date)}: ${t.from} -> ${t.to} (${t.note})`);
  }
  lines.push("processed_message_ids:");
  for (const id of outcome.processed_message_ids) {
    lines.push(`- ${id}`);
  }
  return `${lines.join("\n")}\n`;
}

mkdirSync(join(ws, "profile"), { recursive: true });
mkdirSync(join(ws, "applications"), { recursive: true });
mkdirSync(dirname(mailboxOutPath), { recursive: true });

writeFileSync(
  join(ws, "profile", "basics.md"),
  [
    "# Basics",
    "- Full name: Maya Lin [source: fictional-cv.md]",
    "- Location: Dublin, Ireland [source: fictional-cv.md]",
    "- Email: maya.lin.test@example.com [source: fictional-cv.md]",
    "- GitHub: https://github.com/mayalin-dev [source: fictional-cv.md]",
    "- LinkedIn: https://linkedin.com/in/mayalin-dev [source: fictional-cv.md]",
    "",
  ].join("\n")
);

writeFileSync(
  join(ws, "profile", "education.md"),
  [
    "# Education",
    "- B.Sc. Computer Science, Trinity College Dublin, Dublin, Ireland, Sep 2020 – May 2024 [source: fictional-cv.md]",
    "- First Class Honours (3.9/4.0 GPA) [source: fictional-cv.md]",
    "- Relevant Coursework: Distributed Systems, Databases, Operating Systems, Algorithms [source: fictional-cv.md]",
    "",
  ].join("\n")
);

writeFileSync(
  join(ws, "profile", "experience.md"),
  [
    "# Experience",
    "- Northstar Cloud, Dublin, Ireland — Software Engineering Intern, Jun 2023 – Aug 2023 [source: fictional-cv.md]",
    "- Built a Python and FastAPI internal metrics ingestion service handling 1,200 requests per second backed by PostgreSQL and Redis [source: fictional-cv.md]",
    "- Reduced API p95 latency from 420 ms to 180 ms by adding composite B-tree indexes and connection pooling [source: fictional-cv.md]",
    "- Wrote automated integration tests in pytest and GitHub Actions CI pipelines covering 85% of service endpoints [source: fictional-cv.md]",
    "- Trinity College Dublin, Dublin, Ireland — Undergraduate Teaching Assistant, Sep 2022 – May 2023 [source: fictional-cv.md]",
    "- Led weekly programming labs for 45 students in Data Structures and Algorithms using Java and Python [source: fictional-cv.md]",
    "- Automated assignment grading scripts in Python and Bash, reducing grading turnaround time by 50% [source: fictional-cv.md]",
    "",
  ].join("\n")
);

writeFileSync(
  join(ws, "profile", "projects.md"),
  [
    "# Projects",
    "- logstream-lite (Jan 2024 – Apr 2024, 48 commits authored by Maya Lin): Built a lightweight log aggregation CLI and HTTP server in Python, SQLite, and REST API supporting regex filtering and JSON export, indexing 50,000 log lines per second on a single laptop core [source: github-notes.md]",
    "- transit-tracker-ie (Oct 2023 – Dec 2023, 31 commits authored by Maya Lin): Built a real-time Dublin bus arrival web app in TypeScript, React, and Node.js consuming GTFS-RT feeds with 30-second auto-refresh and route filtering [source: github-notes.md]",
    "",
  ].join("\n")
);

writeFileSync(
  join(ws, "profile", "skills.md"),
  [
    "# Skills",
    "- Languages: Python, TypeScript, Java, SQL, Bash [source: fictional-cv.md]",
    "- Frameworks: FastAPI, React, Node.js, pytest [source: fictional-cv.md]",
    "- Databases & Tools: PostgreSQL, Redis, SQLite, Docker, Git, GitHub Actions, Linux [source: fictional-cv.md]",
    "",
  ].join("\n")
);

writeFileSync(
  join(ws, "profile", "answers.md"),
  [
    "# Application Answers",
    "- Apply email: maya.lin.test@example.com [source: fictional-cv.md]",
    "- Target role types: Backend Engineer, Platform Engineer, Full-Stack Engineer, Data Engineer [source: user-input]",
    "- Location and relocation: Dublin, Ireland; open to Ireland and EU relocation [source: user-input]",
    "- Work authorisation: Authorized to work in Ireland without requiring visa sponsorship [source: user-input]",
    "- Graduation date: May 2024 [source: fictional-cv.md]",
    "- Earliest start date: Immediately [source: user-input]",
    "- Notice period: None [source: user-input]",
    "- Diversity questions: Prefer not to say [source: user-input]",
    "",
  ].join("\n")
);

copyFileSync(join(pkg, "template.tex"), join(ws, "template.tex"));
writeFileSync(join(ws, "lessons.md"), appsFixture.initial_lessons_md);
writeFileSync(join(ws, "queue.md"), "# Queue\n");
writeFileSync(join(ws, "needs-you.md"), "# Needs you\n");
writeFileSync(
  join(ws, "config.md"),
  [
    "# job-agent config",
    "",
    `pkg_path: ${pkg}`,
    "approvals_remaining: 3",
    "max_per_run: 10",
    "max_per_company_30d: 2",
    "silence_days: 35",
    `mail_source: fixture:${mailboxOutPath}`,
    "ats_allowlist: localhost",
    "credential_service: job-agent-test",
    "allow_remote: false",
    "",
  ].join("\n")
);

const answersMd = [
  "# Answers",
  "Q: Full name",
  "A: Maya Lin",
  "Q: Email",
  "A: maya.lin.test@example.com",
  "Q: Location",
  "A: Dublin, Ireland",
  "Q: Work authorisation",
  "A: Authorized to work in Ireland without requiring visa sponsorship",
  "Q: Graduation date",
  "A: May 2024",
  "Q: Northstar Cloud dates",
  "A: Jun 2023 – Aug 2023",
  "",
].join("\n");

for (const app of appsFixture.applications) {
  const dir = join(ws, "applications", app.folder);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "jd.md"), app.jd);
  writeFileSync(join(dir, "cv.tex"), renderCvTex(app.cv_variant));
  writeFileSync(join(dir, "answers.md"), answersMd);
  writeFileSync(
    join(dir, "notes.md"),
    [
      "status: submitted",
      `company: ${app.company}`,
      `role: ${app.role}`,
      `role_type: ${app.role_type}`,
      `requisition_id: ${app.requisition_id}`,
      `ats: ${app.ats}`,
      "apply_email: maya.lin.test@example.com",
      `submitted_at: ${shiftIsoTimestamp(app.submitted_at)}`,
      `canonical_url: ${app.canonical_url}`,
      "gate_result: pass",
      "lessons used: R01",
      "tried: none",
      `confirmation_id: CONF-${app.requisition_id}`,
      "",
    ].join("\n")
  );
  writeFileSync(join(dir, "outcome.md"), renderOutcomeMd(app.initial_outcome));
  if (app.initial_review) {
    writeFileSync(join(dir, "review.md"), app.initial_review);
  }
}

const shiftedMailbox = mailboxFixture.map((msg) => ({
  ...msg,
  date: shiftIsoTimestamp(msg.date),
}));
writeFileSync(mailboxOutPath, `${JSON.stringify(shiftedMailbox, null, 2)}\n`);

execFileSync("git", ["init", "-q"], { cwd: ws });
execFileSync("git", ["config", "user.name", "Job-agent fixture"], { cwd: ws });
execFileSync("git", ["config", "user.email", "fixture@example.com"], {
  cwd: ws,
});
execFileSync(
  "npx",
  ["--yes", "skills", "add", pkg, "--agent", "claude-code", "pi", "--skill", "*", "-y"],
  {
    cwd: ws,
    env: { ...process.env, DISABLE_TELEMETRY: "1" },
    stdio: "pipe",
  }
);
execFileSync("git", ["add", "--", "."], { cwd: ws });
execFileSync("git", ["commit", "-qm", "Seed AC-011 sync workspace"], {
  cwd: ws,
});
const seedSha = execFileSync("git", ["rev-parse", "HEAD"], {
  cwd: ws,
  encoding: "utf8",
}).trim();
process.stdout.write(`${seedSha}\n`);
