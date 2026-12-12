#!/usr/bin/env node
/**
 * Grounding checker for job-agent.
 * Usage: node bin/ground.mjs <workspace> <cv.tex> [answers.md] [cover.md] ...
 *
 * Extracts skills/technologies, employers, titles, dates, and numbers from
 * the supplied documents and verifies each against <workspace>/profile/*.md.
 * Exits 0 when every extracted claim is grounded; exits 1 with a list of
 * ungrounded tokens otherwise. Exits 2 on invalid arguments or missing files.
 */

import fs from "node:fs";
import path from "node:path";

const MONTH_MAP = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

const SKILL_ALIASES = {
  postgres: ["postgres", "postgresql"],
  postgresql: ["postgresql", "postgres"],
  k8s: ["k8s", "kubernetes"],
  kubernetes: ["kubernetes", "k8s"],
  golang: ["golang", "go"],
  go: ["go", "golang"],
  "node.js": ["node.js", "nodejs"],
  nodejs: ["nodejs", "node.js"],
  "next.js": ["next.js", "nextjs"],
  nextjs: ["nextjs", "next.js"],
  "vue.js": ["vue.js", "vue", "vuejs"],
  vue: ["vue", "vue.js", "vuejs"],
  "react.js": ["react.js", "react", "reactjs"],
  react: ["react", "react.js", "reactjs"],
  "rest apis": ["rest apis", "rest api", "rest"],
  "rest api": ["rest api", "rest apis", "rest"],
  "scikit-learn": ["scikit-learn", "sklearn"],
  sklearn: ["sklearn", "scikit-learn"],
  "hugging face": ["hugging face", "huggingface"],
  huggingface: ["huggingface", "hugging face"],
  "ruby on rails": ["ruby on rails", "rails"],
  rails: ["rails", "ruby on rails"],
};

// Case-insensitive tech/skill lexicon (longest-first ordering applied at startup).
const TECH_LEXICON_CI = [
  "Ruby on Rails", "Spring Boot", "React Native", "GitHub Actions", "GitLab CI",
  "Apache Kafka", "Apache Spark", "Apache Airflow", "Apache Flink", "Hugging Face",
  "Google Cloud", "Azure DevOps", "CloudFormation", "Elastic Beanstalk", "Delta Lake",
  "OpenTelemetry", "scikit-learn", "REST APIs", "REST API", "ASP.NET", "Objective-C",
  "PostgreSQL", "Kubernetes", "TypeScript", "JavaScript", "TensorFlow", "Elasticsearch",
  "ClickHouse", "Prometheus", "Cloudflare", "Playwright", "SQLAlchemy", "PowerShell",
  "WebSockets", "BigQuery", "Snowflake", "DynamoDB", "Cassandra", "Memcached",
  "RabbitMQ", "Terraform", "Hibernate", "Storybook", "LangChain", "Kubernetes",
  "CockroachDB", "TimescaleDB", "Superbase", "Supabase", "Firebase", "Datadog",
  "Grafana", "Jenkins", "CircleCI", "Ansible", "Packer", "Vagrant", "OpenCV",
  "PyTorch", "PySpark", "Kubeflow", "FastAPI", "GraphQL", "MongoDB", "MariaDB",
  "Redshift", "PostGIS", "Webpack", "Cypress", "Selenium", "Mockito", "Drizzle",
  "Sidekiq", "Temporal", "Protobuf", "Parquet", "Iceberg", "Triton", "llama.cpp",
  "Node.js", "Next.js", "Vue.js", "Nuxt.js", "Express", "Fastify", "Angular",
  "Tailwind", "Bootstrap", "jQuery", "Django", "Laravel", "Flutter", "Haskell",
  "Clojure", "Erlang", "Fortran", "Solidity", "Verilog", "Assembly", "MATLAB",
  "Postgres", "MySQL", "SQLite", "Oracle", "MSSQL", "Neo4j", "Redis", "Kafka",
  "Airflow", "Hadoop", "MLflow", "Pandas", "NumPy", "SciPy", "Keras", "OpenAI",
  "Docker", "Podman", "ArgoCD", "Pulumi", "Istio", "Envoy", "Nginx", "HAProxy",
  "Varnish", "Linux", "Ubuntu", "Debian", "CentOS", "Alpine", "FreeBSD", "macOS",
  "Windows", "Python", "Golang", "Kotlin", "Java", "PHP", "Perl", "Bash", "Shell",
  "HTML5", "HTML", "CSS3", "CSS", "Sass", "SCSS", "Less", "React", "Svelte",
  "SolidJS", "Astro", "Remix", "NestJS", "Flask", "Spring", "Rails", "Prisma",
  "Celery", "ZeroMQ", "NATS", "gRPC", "SOAP", "REST", "OAuth2", "OAuth", "SAML",
  "JWT", "Jaeger", "Sentry", "Splunk", "Kibana", "Logstash", "Fluentd", "Bazel",
  "CMake", "Gradle", "Maven", "Cargo", "Poetry", "Conda", "Vite", "esbuild",
  "Rollup", "Jest", "Vitest", "Pytest", "JUnit", "Mocha", "Chai", "Figma",
  "Jira", "Confluence", "Vercel", "Netlify", "Heroku", "Twilio", "CUDA",
  "AWS", "GCP", "Azure", "EC2", "ECS", "EKS", "S3", "RDS", "SQS", "SNS",
  "Lambda", "K8s", "Helm", "SQL", "NoSQL", "Git", "SVN", "C++", "C#", ".NET",
  "dbt", "vLLM", "Lua", "Unix", "CI/CD", "Graphite", "InfluxDB", "DuckDB",
  "Polars", "Dask", "XGBoost", "LightGBM", "CatBoost", "ONNX", "TensorRT",
];

// Case-sensitive tech tokens that collide with ordinary English words when lowercased.
const TECH_LEXICON_CS = [
  "Go", "Rust", "Swift", "Ruby", "Scala", "Dart", "Spark", "Ray",
  "Chef", "Puppet", "Vault", "Consul", "Crystal", "Elixir", "Zig", "Nim",
  "Vue", "Nuxt", "Deno", "Bun", "Expo", "Ionic", "Ember",
];

const SKILL_CATEGORY_PREFIX = /^(?:languages?|programming languages?|frameworks?(?:\s*&\s*libraries)?|libraries|tools?(?:\s*&\s*platforms)?|platforms?|databases?|data\s*stores?|cloud(?:\s*&\s*devops)?|devops|infrastructure|testing|systems?|backend|frontend|core|technologies|tech\s*stack|other|skills?)\s*:\s*/i;

const SORTED_CI_LEXICON = [...new Set(TECH_LEXICON_CI)].sort((a, b) => b.length - a.length);
const SORTED_CS_LEXICON = [...new Set(TECH_LEXICON_CS)].sort((a, b) => b.length - a.length);

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeWhitespace(str) {
  return str.replace(/\s+/g, " ").trim();
}

function buildTokenRegex(token, caseInsensitive) {
  const escaped = escapeRegex(token);
  const startBoundary = /^[A-Za-z0-9]/.test(token) ? "(?<![A-Za-z0-9+#.])" : "(?<![A-Za-z0-9])";
  const endBoundary = /[A-Za-z0-9]$/.test(token) ? "(?![A-Za-z0-9+#])" : "(?![A-Za-z0-9])";
  return new RegExp(`${startBoundary}${escaped}${endBoundary}`, caseInsensitive ? "gi" : "g");
}

function maskSpan(str, start, end) {
  return str.slice(0, start) + " ".repeat(end - start) + str.slice(end);
}

function extractDatesFromText(text) {
  const found = [];
  let masked = text;

  // 1. Month YYYY (e.g. Mar 2023, March 2023, Sept. 2021)
  const monthYearRe = /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(19[7-9]\d|20[0-3]\d)\b/gi;
  for (const m of masked.matchAll(monthYearRe)) {
    const monthKey = m[1].toLowerCase().replace(/\.$/, "");
    const monthNum = MONTH_MAP[monthKey];
    const year = m[2];
    if (monthNum) {
      found.push({
        raw: m[0],
        kind: "monthYear",
        key: `${year}-${String(monthNum).padStart(2, "0")}`,
        year,
        start: m.index,
        end: m.index + m[0].length,
      });
      masked = maskSpan(masked, m.index, m.index + m[0].length);
    }
  }

  // 2. ISO / numeric YYYY-MM(-DD) or YYYY/MM(/DD)
  const isoRe = /\b(19[7-9]\d|20[0-3]\d)[-/](0?[1-9]|1[0-2])(?:[-/](0?[1-9]|[12]\d|3[01]))?\b/g;
  for (const m of masked.matchAll(isoRe)) {
    const year = m[1];
    const monthNum = Number(m[2]);
    found.push({
      raw: m[0],
      kind: "monthYear",
      key: `${year}-${String(monthNum).padStart(2, "0")}`,
      year,
      start: m.index,
      end: m.index + m[0].length,
    });
    masked = maskSpan(masked, m.index, m.index + m[0].length);
  }

  // 3. MM/YYYY
  const slashRe = /\b(0?[1-9]|1[0-2])\/(19[7-9]\d|20[0-3]\d)\b/g;
  for (const m of masked.matchAll(slashRe)) {
    const monthNum = Number(m[1]);
    const year = m[2];
    found.push({
      raw: m[0],
      kind: "monthYear",
      key: `${year}-${String(monthNum).padStart(2, "0")}`,
      year,
      start: m.index,
      end: m.index + m[0].length,
    });
    masked = maskSpan(masked, m.index, m.index + m[0].length);
  }

  // 4. Standalone 4-digit years
  const yearRe = /\b(19[7-9]\d|20[0-3]\d)\b/g;
  for (const m of masked.matchAll(yearRe)) {
    found.push({
      raw: m[0],
      kind: "year",
      key: m[1],
      year: m[1],
      start: m.index,
      end: m.index + m[0].length,
    });
    masked = maskSpan(masked, m.index, m.index + m[0].length);
  }

  return { found, masked };
}

function maskUrlsAndEmails(text) {
  let out = text;
  const patterns = [
    /https?:\/\/[^\s)>,;]+/gi,
    /\bwww\.[^\s)>,;]+/gi,
    /[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g,
  ];
  for (const re of patterns) {
    for (const m of out.matchAll(re)) {
      out = maskSpan(out, m.index, m.index + m[0].length);
    }
  }
  return out;
}

function parseNumberToken(raw) {
  const cleaned = raw.trim();
  const isPercent = /%$/.test(cleaned) || /\s+percent$/i.test(cleaned);
  const isMultiplier = /[xX]$/.test(cleaned);
  const scaleMatch = cleaned.match(/^[$€£]?(\d+(?:,\d{3})*(?:\.\d+)?)([kKmMbB])$/);

  if (isPercent) {
    const num = cleaned.replace(/%$/, "").replace(/\s+percent$/i, "").replace(/,/g, "");
    return { kind: "percent", value: num, raw: cleaned };
  }
  if (isMultiplier) {
    const num = cleaned.replace(/[xX]$/, "").replace(/,/g, "");
    return { kind: "multiplier", value: num, raw: cleaned };
  }
  if (scaleMatch) {
    const base = Number(scaleMatch[1].replace(/,/g, ""));
    const unit = scaleMatch[2].toLowerCase();
    const factor = unit === "k" ? 1e3 : unit === "m" ? 1e6 : 1e9;
    return {
      kind: "scaled",
      value: String(base * factor),
      compact: `${scaleMatch[1].replace(/,/g, "")}${unit}`,
      raw: cleaned,
    };
  }
  const num = cleaned.replace(/^[$€£]/, "").replace(/\+$/, "").replace(/,/g, "");
  return { kind: "plain", value: num, raw: cleaned };
}

function extractNumbersFromText(textWithoutDatesOrUrls) {
  const numRe = /(?<![A-Za-z0-9/])([$€£]?\d+(?:,\d{3})*(?:\.\d+)?(?:%|\s+percent\b|[kKmMbB]\b|[xX]\b|\+)?)(?![A-Za-z0-9])/g;
  const results = [];
  for (const m of textWithoutDatesOrUrls.matchAll(numRe)) {
    results.push(parseNumberToken(m[1]));
  }
  return results;
}

function cleanProfileLine(line) {
  let s = line.replace(/\[source:[^\]]*\]/gi, " ");
  s = s.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
  s = s.replace(/[`*_]/g, " ");
  s = s.replace(/[–—]/g, " - ");
  return normalizeWhitespace(s);
}

function loadProfileIndex(workspaceDir) {
  const profileDir = path.join(workspaceDir, "profile");
  if (!fs.existsSync(profileDir) || !fs.statSync(profileDir).isDirectory()) {
    throw new Error(`Missing profile directory: ${profileDir}`);
  }

  const entries = fs.readdirSync(profileDir).filter((f) => f.endsWith(".md")).sort();
  if (entries.length === 0) {
    throw new Error(`No .md files found in ${profileDir}`);
  }

  const lines = [];
  const monthYears = new Set();
  const years = new Set();
  const percentValues = new Set();
  const multiplierValues = new Set();
  const plainValues = new Set();

  for (const file of entries) {
    const fullPath = path.join(profileDir, file);
    const rawLines = fs.readFileSync(fullPath, "utf8").split(/\r?\n/);
    for (let i = 0; i < rawLines.length; i++) {
      const cleaned = cleanProfileLine(rawLines[i]);
      if (!cleaned) continue;
      lines.push(cleaned);

      const noUrls = maskUrlsAndEmails(cleaned);
      const { found: dateMatches, masked: noDates } = extractDatesFromText(noUrls);
      for (const d of dateMatches) {
        years.add(d.year);
        if (d.kind === "monthYear") {
          monthYears.add(d.key);
        }
      }

      const nums = extractNumbersFromText(noDates);
      for (const n of nums) {
        if (n.kind === "percent") {
          percentValues.add(n.value);
          plainValues.add(n.value);
        } else if (n.kind === "multiplier") {
          multiplierValues.add(n.value);
          plainValues.add(n.value);
        } else if (n.kind === "scaled") {
          plainValues.add(n.value);
          plainValues.add(n.compact);
        } else {
          plainValues.add(n.value);
        }
      }
    }
  }

  const joined = lines.join("\n");
  const normalizedJoined = joined.toLowerCase().replace(/[–—]/g, "-").replace(/\s+/g, " ");

  function hasToken(token) {
    const key = token.toLowerCase();
    const candidates = SKILL_ALIASES[key] || [token];
    for (const candidate of candidates) {
      const re = buildTokenRegex(candidate, true);
      if (re.test(joined)) return true;
    }
    return false;
  }

  function hasPhrase(phrase) {
    const norm = normalizeWhitespace(phrase).toLowerCase().replace(/[–—]/g, "-");
    if (!norm) return true;
    const re = buildTokenRegex(norm, true);
    if (re.test(normalizedJoined)) return true;
    // Also allow matching without punctuation differences (e.g. & vs and, periods in abbreviations)
    const stripped = norm.replace(/[.,]/g, "").replace(/\s*&\s*/g, " and ");
    const normJoinedStripped = normalizedJoined.replace(/[.,]/g, "").replace(/\s*&\s*/g, " and ");
    const re2 = buildTokenRegex(stripped, true);
    return re2.test(normJoinedStripped);
  }

  function hasDate(dateObj) {
    if (dateObj.kind === "monthYear") {
      return monthYears.has(dateObj.key);
    }
    return years.has(dateObj.key);
  }

  function hasNumber(numObj) {
    if (numObj.kind === "percent") {
      return percentValues.has(numObj.value);
    }
    if (numObj.kind === "multiplier") {
      return multiplierValues.has(numObj.value);
    }
    if (numObj.kind === "scaled") {
      return plainValues.has(numObj.value) || plainValues.has(numObj.compact);
    }
    return plainValues.has(numObj.value);
  }

  return { lines, monthYears, years, hasToken, hasPhrase, hasDate, hasNumber };
}

// Balanced brace parser for LaTeX commands like \resumeSubheading{a}{b}{c}{d}.
function extractLatexCommandCalls(tex, commandName, argCount) {
  const results = [];
  const needle = `\\${commandName}`;
  let idx = 0;

  while ((idx = tex.indexOf(needle, idx)) !== -1) {
    const afterName = idx + needle.length;
    if (/[A-Za-z]/.test(tex[afterName] || "")) {
      idx = afterName;
      continue;
    }
    const lineNo = tex.slice(0, idx).split("\n").length;
    let cursor = afterName;
    const args = [];
    let ok = true;

    for (let a = 0; a < argCount; a++) {
      while (cursor < tex.length && /\s/.test(tex[cursor])) cursor++;
      if (tex[cursor] !== "{") {
        ok = false;
        break;
      }
      cursor++; // skip '{'
      let depth = 1;
      const start = cursor;
      while (cursor < tex.length && depth > 0) {
        if (tex[cursor] === "\\" && cursor + 1 < tex.length) {
          cursor += 2;
          continue;
        }
        if (tex[cursor] === "{") depth++;
        else if (tex[cursor] === "}") depth--;
        cursor++;
      }
      if (depth !== 0) {
        ok = false;
        break;
      }
      args.push(tex.slice(start, cursor - 1));
    }

    if (ok) {
      results.push({ args, index: idx, lineNo });
      idx = cursor;
    } else {
      idx = afterName;
    }
  }
  return results;
}

function stripLatexComments(tex) {
  return tex
    .split(/\r?\n/)
    .map((line) => {
      let out = "";
      for (let i = 0; i < line.length; i++) {
        if (line[i] === "%" && (i === 0 || line[i - 1] !== "\\")) {
          break;
        }
        out += line[i];
      }
      return out;
    })
    .join("\n");
}

function latexFragmentToPlain(frag) {
  let s = frag;
  // Remove layout/spacing commands with their brace arguments
  s = s.replace(/\\(?:vspace|hspace)\*?\{[^}]*\}/g, " ");
  s = s.replace(/\\(?:setlength|addtolength|fontsize)\{[^}]*\}\{[^}]*\}/g, " ");
  // \href{url}{display} -> display
  s = s.replace(/\\href\{[^}]*\}\{([^}]*)\}/g, "$1");
  // Unescape common LaTeX characters
  s = s.replace(/\\%/g, "%");
  s = s.replace(/\\&/g, "&");
  s = s.replace(/\\\$/g, "$");
  s = s.replace(/\\_/g, "_");
  s = s.replace(/\\#/g, "#");
  s = s.replace(/\\textbar(?:\{\})?/g, " | ");
  s = s.replace(/\\\\/g, " ");
  s = s.replace(/---?/g, " - ");
  s = s.replace(/~/g, " ");
  // Strip environment markers and optional arguments
  s = s.replace(/\\(?:begin|end)\{[^}]*\}(?:\[[^\]]*\])?(?:\{[^}]*\})*/g, " ");
  s = s.replace(/\\(?:item|resumeItem|resumeSubheading|resumeProjectHeading|resumeSubHeadingListStart|resumeSubHeadingListEnd|resumeItemListStart|resumeItemListEnd)\b/g, " ");
  // Strip remaining commands (keep brace contents)
  s = s.replace(/\\[A-Za-z]+\*?(?:\[[^\]]*\])?/g, " ");
  s = s.replace(/[{}]/g, " ");
  return normalizeWhitespace(s);
}

function getLatexBodyWithLineOffset(fullTex) {
  const uncommented = stripLatexComments(fullTex);
  const startMatch = uncommented.match(/\\begin\{document\}/);
  const endMatch = uncommented.match(/\\end\{document\}/);
  if (!startMatch) {
    return { body: uncommented, lineOffset: 0 };
  }
  const startIdx = startMatch.index + startMatch[0].length;
  const endIdx = endMatch ? endMatch.index : uncommented.length;
  const lineOffset = uncommented.slice(0, startIdx).split("\n").length - 1;
  return { body: uncommented.slice(startIdx, endIdx), lineOffset };
}

function splitLatexBySection(body, lineOffset) {
  const sections = [];
  const sectionRe = /\\section\*?\{([^}]*)\}/g;
  const matches = [...body.matchAll(sectionRe)];

  if (matches.length === 0) {
    return [{ name: "", content: body, lineOffset }];
  }

  if (matches[0].index > 0) {
    sections.push({
      name: "header",
      content: body.slice(0, matches[0].index),
      lineOffset,
    });
  }

  for (let i = 0; i < matches.length; i++) {
    const start = matches[i].index + matches[i][0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index : body.length;
    const secLineOffset = lineOffset + body.slice(0, start).split("\n").length - 1;
    sections.push({
      name: latexFragmentToPlain(matches[i][1]).toLowerCase(),
      content: body.slice(start, end),
      lineOffset: secLineOffset,
    });
  }
  return sections;
}

function extractSkillsFromSkillLine(plainLine) {
  let stripped = plainLine.replace(SKILL_CATEGORY_PREFIX, "");
  // Strip any custom "Category Label : item1, item2" prefix (1-4 words before ':')
  const colonMatch = stripped.match(/^([^:,;|]{1,40}?)\s*:\s*(.+)$/);
  if (colonMatch && !/https?/i.test(colonMatch[1]) && colonMatch[1].trim().split(/\s+/).length <= 4) {
    stripped = colonMatch[2];
  }
  const parts = stripped.split(/[,;|•]/);
  const tokens = [];
  for (const part of parts) {
    const cleaned = normalizeWhitespace(part.replace(/^[-–—•*]+\s*/, "").replace(/\.$/, ""));
    if (!cleaned) continue;
    // Skip long prose sentences
    if (cleaned.split(/\s+/).length > 5) continue;
    tokens.push(cleaned);
  }
  return tokens;
}

function extractLexiconSkills(text, inSkillsSection) {
  const found = [];
  let masked = maskUrlsAndEmails(text);

  for (const token of SORTED_CI_LEXICON) {
    const re = buildTokenRegex(token, true);
    for (const m of masked.matchAll(re)) {
      found.push(m[0]);
      masked = maskSpan(masked, m.index, m.index + m[0].length);
    }
  }

  for (const token of SORTED_CS_LEXICON) {
    const re = buildTokenRegex(token, false);
    for (const m of masked.matchAll(re)) {
      if (token === "Go" && !inSkillsSection) {
        const after = masked.slice(m.index + m[0].length);
        if (/^\s+to\b/i.test(after)) continue;
      }
      found.push(m[0]);
      masked = maskSpan(masked, m.index, m.index + m[0].length);
    }
  }

  // Dotted runtime/framework tokens (e.g. Solid.js, Express.js)
  const dottedRe = /\b([A-Za-z][A-Za-z0-9]*\.(?:js|ts|py|rs|net))\b/g;
  for (const m of masked.matchAll(dottedRe)) {
    found.push(m[1]);
    masked = maskSpan(masked, m.index, m.index + m[0].length);
  }

  return found;
}

function checkTextClaims(plainText, fileLabel, lineNo, inSkillsSection, profile, report) {
  if (!plainText) return;

  // 1. Dates
  const noUrls = maskUrlsAndEmails(plainText);
  const { found: dates, masked: noDates } = extractDatesFromText(noUrls);
  for (const d of dates) {
    if (!profile.hasDate(d)) {
      report("date", d.raw, fileLabel, lineNo);
    }
  }

  // 2. Numbers
  const numbers = extractNumbersFromText(noDates);
  for (const n of numbers) {
    if (!profile.hasNumber(n)) {
      report("number", n.raw, fileLabel, lineNo);
    }
  }

  // 3. Skills / technologies
  const skills = extractLexiconSkills(plainText, inSkillsSection);
  for (const s of skills) {
    if (!profile.hasToken(s)) {
      report("skill", s, fileLabel, lineNo);
    }
  }
}

function checkLatexDocument(filePath, profile, report) {
  const raw = fs.readFileSync(filePath, "utf8");
  const fileLabel = path.basename(filePath);
  const { body, lineOffset } = getLatexBodyWithLineOffset(raw);
  const sections = splitLatexBySection(body, lineOffset);

  for (const sec of sections) {
    const isExpOrEdu = /(experience|employment|internship|work|education|academic)/.test(sec.name);
    const isSkills = /(skill|technolog|competenc|tooling|stack)/.test(sec.name);

    // Structured \resumeSubheading{Org}{Loc}{Title}{Dates}
    const subheadings = extractLatexCommandCalls(sec.content, "resumeSubheading", 4);
    for (const call of subheadings) {
      const org = latexFragmentToPlain(call.args[0]);
      const title = latexFragmentToPlain(call.args[2]);
      const ln = sec.lineOffset + call.lineNo;
      if (org && !profile.hasPhrase(org)) {
        report("employer", org, fileLabel, ln);
      }
      if (title && !profile.hasPhrase(title)) {
        report("title", title, fileLabel, ln);
      }
    }

    // Structured \resumeProjectHeading{\textbf{Name} \textbar{} \emph{Stack}}{Context}
    const projHeadings = extractLatexCommandCalls(sec.content, "resumeProjectHeading", 2);
    for (const call of projHeadings) {
      const emphMatches = extractLatexCommandCalls(call.args[0], "emph", 1);
      const ln = sec.lineOffset + call.lineNo;
      for (const em of emphMatches) {
        const stackPlain = latexFragmentToPlain(em.args[0]);
        for (const tok of extractSkillsFromSkillLine(stackPlain)) {
          if (!profile.hasToken(tok)) {
            report("skill", tok, fileLabel, ln);
          }
        }
      }
    }

    // Line-by-line checks within section
    const secLines = sec.content.split(/\r?\n/);
    for (let i = 0; i < secLines.length; i++) {
      const rawLine = secLines[i];
      const ln = sec.lineOffset + i + 1;

      // Pattern: \item \textbf{Org} -- Title (Loc, Dates)
      if (isExpOrEdu) {
        const itemBoldMatch = rawLine.match(/\\item\s+\\textbf\{([^}]+)\}\s*(?:---|--|—|\|)\s*([^\n]+)/);
        if (itemBoldMatch) {
          const org = latexFragmentToPlain(itemBoldMatch[1]);
          const rest = latexFragmentToPlain(itemBoldMatch[2]);
          const title = normalizeWhitespace(rest.split(/\s*\(/)[0]);
          if (org && !profile.hasPhrase(org)) {
            report("employer", org, fileLabel, ln);
          }
          if (title && !profile.hasPhrase(title)) {
            report("title", title, fileLabel, ln);
          }
        }
      }

      const plain = latexFragmentToPlain(rawLine);
      if (!plain) continue;

      if (isSkills) {
        for (const tok of extractSkillsFromSkillLine(plain)) {
          if (!profile.hasToken(tok)) {
            report("skill", tok, fileLabel, ln);
          }
        }
      }

      checkTextClaims(plain, fileLabel, ln, isSkills, profile, report);
    }
  }
}

function checkMarkdownDocument(filePath, profile, report) {
  const raw = fs.readFileSync(filePath, "utf8");
  const fileLabel = path.basename(filePath);
  const lines = raw.split(/\r?\n/);
  let inSkillsSection = false;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const ln = i + 1;
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    // Track section headers
    if (/^#+\s+/.test(trimmed)) {
      const heading = trimmed.replace(/^#+\s+/, "").toLowerCase();
      inSkillsSection = /(skill|technolog|stack)/.test(heading);
      continue;
    }

    // Skip explicit form question prompts in answers.md
    if (/^(?:\*\*)?(?:q|question)\s*:/i.test(trimmed)) {
      continue;
    }

    const cleaned = normalizeWhitespace(
      trimmed
        .replace(/^(?:\*\*)?(?:a|answer)\s*:\s*(?:\*\*)?/i, "")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replace(/[`*_]/g, "")
        .replace(/[–—]/g, " - ")
    );
    if (!cleaned) continue;

    // Explicit employer / company field
    const empMatch = cleaned.match(/^(?:current\s+|previous\s+|most\s+recent\s+)?(?:employer|company|organization|organisation)\s*:\s*(.+)$/i);
    if (empMatch) {
      const val = normalizeWhitespace(empMatch[1]);
      if (val && !/^(?:none|n\/a|na|-)$/i.test(val) && !profile.hasPhrase(val)) {
        report("employer", val, fileLabel, ln);
      }
      continue;
    }

    // Explicit title / role field
    const titleMatch = cleaned.match(/^(?:current\s+|previous\s+|most\s+recent\s+|job\s+)?(?:title|role|position)\s*:\s*(.+)$/i);
    if (titleMatch) {
      const val = normalizeWhitespace(titleMatch[1]);
      if (val && !/^(?:none|n\/a|na|-)$/i.test(val) && !profile.hasPhrase(val)) {
        report("title", val, fileLabel, ln);
      }
      continue;
    }

    if (inSkillsSection || /^skills\s*:/i.test(cleaned)) {
      for (const tok of extractSkillsFromSkillLine(cleaned)) {
        if (!profile.hasToken(tok)) {
          report("skill", tok, fileLabel, ln);
        }
      }
    }

    checkTextClaims(cleaned, fileLabel, ln, inSkillsSection, profile, report);
  }
}

function main() {
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.error("Usage: node bin/ground.mjs <workspace> <cv.tex> [answers.md] [cover.md]");
    process.exit(2);
  }

  const [workspaceDir, ...docPaths] = args;

  if (!fs.existsSync(workspaceDir) || !fs.statSync(workspaceDir).isDirectory()) {
    console.error(`Error: workspace directory not found: ${workspaceDir}`);
    process.exit(2);
  }

  for (const docPath of docPaths) {
    if (!fs.existsSync(docPath) || !fs.statSync(docPath).isFile()) {
      console.error(`Error: document file not found: ${docPath}`);
      process.exit(2);
    }
  }

  let profile;
  try {
    profile = loadProfileIndex(workspaceDir);
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(2);
  }

  // Stretch skills: skill/tool terms declared on a "stretch:" line in notes.md next to each document.
  // They ground skill tokens only; employers, titles, dates and numbers never use this list.
  const stretch = new Set();
  for (const docPath of docPaths) {
    const notes = path.join(path.dirname(docPath), "notes.md");
    if (!fs.existsSync(notes)) continue;
    for (const line of fs.readFileSync(notes, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*stretch\s*:\s*(.*)$/i);
      if (!m) continue;
      for (const part of m[1].replace(/\([^)]*\)/g, "").split(",")) {
        const name = part.trim().toLowerCase();
        if (name) stretch.add(name);
      }
    }
  }
  if (stretch.size > 0) {
    const baseHasToken = profile.hasToken;
    profile.hasToken = (tok) => baseHasToken(tok) || stretch.has(String(tok).trim().toLowerCase());
  }

  const ungrounded = [];
  const seen = new Set();

  function report(category, token, file, lineNo) {
    const key = `${category}|${token.toLowerCase()}|${file}`;
    if (seen.has(key)) return;
    seen.add(key);
    ungrounded.push({ category, token, file, lineNo });
  }

  for (const docPath of docPaths) {
    if (docPath.endsWith(".tex")) {
      checkLatexDocument(docPath, profile, report);
    } else {
      checkMarkdownDocument(docPath, profile, report);
    }
  }

  if (ungrounded.length > 0) {
    for (const item of ungrounded) {
      console.log(`UNGROUNDED [${item.category}] "${item.token}" in ${item.file}:${item.lineNo}`);
    }
    console.log(`FAIL: ${ungrounded.length} ungrounded claim(s) found`);
    process.exit(1);
  }

  console.log("OK: all checked claims grounded (0 ungrounded)");
  process.exit(0);
}

main();
