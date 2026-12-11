#!/usr/bin/env bash
set -euo pipefail

# Compile a LaTeX CV and verify A4 size, expected page count, clean text
# extraction, and absence of copied 5-word phrases from examples/arjun-cv.tex.

usage() {
  echo "Usage: check.sh <cv.tex>" >&2
  exit 2
}

if [[ $# -ne 1 ]]; then
  usage
fi

TEX_INPUT="$1"
if [[ ! -f "$TEX_INPUT" || ! -r "$TEX_INPUT" ]]; then
  echo "ERROR: CV file not found or not readable: $TEX_INPUT" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REF_CV="$SCRIPT_DIR/examples/arjun-cv.tex"

if [[ ! -f "$REF_CV" ]]; then
  echo "ERROR: Reference CV missing at $REF_CV" >&2
  exit 1
fi

for tool in pdfinfo pdftotext node; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "ERROR: Required tool not found on PATH: $tool" >&2
    exit 1
  fi
done

TEX_DIR="$(cd "$(dirname "$TEX_INPUT")" && pwd)"
TEX_FILE="$(basename "$TEX_INPUT")"
TEX_ABS="$TEX_DIR/$TEX_FILE"
BASE_NAME="${TEX_FILE%.tex}"
PDF_PATH="$TEX_DIR/$BASE_NAME.pdf"

# 1. Compile with tectonic if available, otherwise pdflatex
if command -v tectonic >/dev/null 2>&1; then
  if ! COMPILE_OUT="$(tectonic --outdir "$TEX_DIR" "$TEX_ABS" 2>&1)"; then
    echo "ERROR: tectonic compilation failed for $TEX_ABS" >&2
    echo "$COMPILE_OUT" >&2
    exit 1
  fi
elif command -v pdflatex >/dev/null 2>&1; then
  if ! COMPILE_OUT="$(pdflatex -interaction=nonstopmode -halt-on-error -output-directory="$TEX_DIR" "$TEX_ABS" 2>&1)"; then
    echo "ERROR: pdflatex compilation failed for $TEX_ABS" >&2
    echo "$COMPILE_OUT" >&2
    exit 1
  fi
  if ! COMPILE_OUT="$(pdflatex -interaction=nonstopmode -halt-on-error -output-directory="$TEX_DIR" "$TEX_ABS" 2>&1)"; then
    echo "ERROR: pdflatex second pass failed for $TEX_ABS" >&2
    echo "$COMPILE_OUT" >&2
    exit 1
  fi
  rm -f "$TEX_DIR/$BASE_NAME.aux" "$TEX_DIR/$BASE_NAME.out" "$TEX_DIR/$BASE_NAME.log"
else
  echo "ERROR: Neither tectonic nor pdflatex found on PATH" >&2
  exit 1
fi

if [[ ! -s "$PDF_PATH" ]]; then
  echo "ERROR: Expected PDF was not produced: $PDF_PATH" >&2
  exit 1
fi

PDF_INFO="$(pdfinfo "$PDF_PATH")"
PDF_TEXT="$(pdftotext "$PDF_PATH" -)"

node - "$TEX_ABS" "$REF_CV" "$PDF_INFO" "$PDF_TEXT" <<'NODE'
const fs = require("fs");

const [texPath, refPath, pdfInfo, pdfText] = process.argv.slice(2);
const errors = [];

const texContent = fs.readFileSync(texPath, "utf8");
const refContent = fs.readFileSync(refPath, "utf8");

// 2. Verify A4 page size (595.28 x 841.89 pts, ±2.5 pts)
const sizeMatch = pdfInfo.match(/^Page size:\s*([0-9.]+)\s*x\s*([0-9.]+)\s*pts(.*)$/m);
if (!sizeMatch) {
  errors.push("Could not determine PDF page size from pdfinfo");
} else {
  const width = parseFloat(sizeMatch[1]);
  const height = parseFloat(sizeMatch[2]);
  const isA4 = Math.abs(width - 595.28) <= 2.5 && Math.abs(height - 841.89) <= 2.5;
  if (!isA4) {
    errors.push(
      `PDF page size is not A4: got ${width} x ${height} pts${sizeMatch[3] || ""} (expected ~595.28 x 841.89 pts A4)`
    );
  }
}

// 3. Verify page count matches % PAGES: <N>
const expectedPagesMatch = texContent.match(/^\s*%\s*PAGES:\s*(\d+)\b/m);
const actualPagesMatch = pdfInfo.match(/^Pages:\s*(\d+)\s*$/m);
if (!expectedPagesMatch) {
  errors.push("Missing `% PAGES: <N>` comment in CV source");
} else if (!actualPagesMatch) {
  errors.push("Could not determine PDF page count from pdfinfo");
} else {
  const expectedPages = parseInt(expectedPagesMatch[1], 10);
  const actualPages = parseInt(actualPagesMatch[1], 10);
  if (actualPages !== expectedPages) {
    errors.push(
      `Page count mismatch: PDF has ${actualPages} page(s), expected ${expectedPages} from % PAGES: comment`
    );
  }
}

// 4. Verify pdftotext extraction is clean (no broken words, contact line present)
const trimmedText = pdfText.trim();
if (trimmedText.length === 0) {
  errors.push("pdftotext extracted empty text from PDF");
} else {
  if (pdfText.includes("\uFFFD")) {
    errors.push("pdftotext output contains Unicode replacement characters (broken glyph encoding)");
  }
  if (/[\x00-\x08\x0B\x0E-\x1F]/.test(pdfText)) {
    errors.push("pdftotext output contains stray control characters");
  }

  // Check for hyphenated word breaks across lines
  const hyphenBreak = pdfText.match(/[a-z]{2,}-\r?\n[a-z]{2,}/);
  if (hyphenBreak) {
    errors.push(`pdftotext output contains a broken hyphenated word: ${JSON.stringify(hyphenBreak[0])}`);
  }

  // Check for spaced-out single-letter broken words (e.g. "S o f t w a r e")
  const spacedWord = pdfText.match(/(?:^|\s)([A-Za-z] [a-z] [a-z] [a-z])(?:\s|$)/);
  if (spacedWord) {
    errors.push(`pdftotext output contains spaced-out broken word: ${JSON.stringify(spacedWord[1])}`);
  }

  // Check for long glued alphabetic tokens (missing interword spaces) outside URLs/emails
  const nonUrlTokens = pdfText.split(/\s+/).filter((tok) => !/https?:\/\/|@|\.com|\.org|\.net|\.io|\.dev|\.online|\.ie/i.test(tok));
  for (const tok of nonUrlTokens) {
    const cleanAlpha = tok.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, "");
    if (/^[A-Za-z]{35,}$/.test(cleanAlpha)) {
      errors.push(`pdftotext output contains glued/unspaced word: ${cleanAlpha}`);
      break;
    }
  }

  // Check that a contact line is present in the top 10 non-empty lines
  const topLines = pdfText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .slice(0, 10)
    .join("\n");

  const hasEmail = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(topLines);
  const hasUrl = /(?:https?:\/\/\S+|(?:github|linkedin)\.com\/\S+|\b[a-z0-9][a-z0-9-]*\.(?:com|org|net|io|dev|online|ie|uk|edu|me|co)\b)/i.test(topLines);
  const hasPhone = /(?:\+?\d[\d\s().-]{7,}\d)/.test(topLines);

  if (!hasEmail && !hasUrl && !hasPhone) {
    errors.push("Contact line missing from top of extracted PDF text (expected email, phone, or profile/site URL)");
  }
}

// 5. Verify no 5-word phrase (outside LaTeX boilerplate) is copied from examples/arjun-cv.tex
function extractBodyWords(latex) {
  let body = latex;
  const beginIdx = body.indexOf("\\begin{document}");
  if (beginIdx !== -1) {
    body = body.slice(beginIdx + "\\begin{document}".length);
  }
  const endIdx = body.indexOf("\\end{document}");
  if (endIdx !== -1) {
    body = body.slice(0, endIdx);
  }

  // Remove unescaped LaTeX comments
  body = body.replace(/(^|[^\\])%[^\n]*/g, "$1");

  // Keep only display text of \href{url}{display}
  body = body.replace(/\\href\{[^}]*\}\{([^}]*)\}/g, " $1 ");

  // Remove structural environment / spacing commands with their arguments
  body = body.replace(/\\(?:begin|end)\{[^}]*\}(?:\[[^\]]*\])?/g, " ");
  body = body.replace(/\\(?:vspace|hspace)\*?\{[^}]*\}/g, " ");
  body = body.replace(/\\(?:setlength|addtolength)\{[^}]*\}\{[^}]*\}/g, " ");
  body = body.replace(/\\hypersetup\{[^}]*\}/g, " ");

  // Unescape common LaTeX punctuation escapes
  body = body.replace(/\\([%$&#_])/g, "$1");

  // Strip remaining LaTeX commands
  body = body.replace(/\\[A-Za-z@]+\*?/g, " ");
  body = body.replace(/\\[^A-Za-z@\s]/g, " ");

  // Tokenize into lowercase alphanumeric words
  const words = body.toLowerCase().match(/[a-z0-9]+/g) || [];
  return words;
}

function ngrams(words, n) {
  const set = new Set();
  for (let i = 0; i <= words.length - n; i++) {
    set.add(words.slice(i, i + n).join(" "));
  }
  return set;
}

const refNgrams = ngrams(extractBodyWords(refContent), 5);
const cvWords = extractBodyWords(texContent);
const copied = [];
for (let i = 0; i <= cvWords.length - 5; i++) {
  const phrase = cvWords.slice(i, i + 5).join(" ");
  if (refNgrams.has(phrase)) {
    copied.push(phrase);
    if (copied.length >= 3) break;
  }
}

if (copied.length > 0) {
  errors.push(
    `Copied 5-word phrase(s) from examples/arjun-cv.tex detected: ${copied.map((p) => `"${p}"`).join(", ")}`
  );
}

if (errors.length > 0) {
  for (const err of errors) {
    console.error(`CHECK FAIL: ${err}`);
  }
  process.exit(1);
}

console.log(`CHECK PASS: ${texPath}`);
NODE
