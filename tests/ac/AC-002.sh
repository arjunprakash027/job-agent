#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
CHECK_SCRIPT="${1:-$REPO_ROOT/check.sh}"

fail() {
  echo "FAIL AC-002: $*" >&2
  exit 1
}

if [[ ! -f "$CHECK_SCRIPT" ]]; then
  fail "missing check script at $CHECK_SCRIPT"
fi

if [[ ! -f "$REPO_ROOT/examples/arjun-cv.tex" ]]; then
  fail "missing reference CV at $REPO_ROOT/examples/arjun-cv.tex"
fi

mkdir -p "$REPO_ROOT/tests/tmp"
TMP_DIR="$(mktemp -d "$REPO_ROOT/tests/tmp/ac-002-XXXXXX")"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

write_fixture() {
  local out_path="$1"
  local pages_comment="$2"
  local doc_class="$3"
  local header_contact="$4"
  local extra_bullet="$5"

  cat > "$out_path" <<EOF
% ${pages_comment}
\documentclass[${doc_class},11pt]{article}
\usepackage[empty]{fullpage}
\usepackage{titlesec}
\usepackage{enumitem}
\usepackage[hidelinks]{hyperref}
\usepackage[T1]{fontenc}
\usepackage{lmodern}
\usepackage{iftex}
\ifPDFTeX
  \input{glyphtounicode}
  \pdfgentounicode=1
  \pdfinterwordspaceon
\fi
\raggedbottom
\raggedright
\titleformat{\section}{\vspace{-4pt}\bfseries\raggedright\large}{}{0em}{}[\titlerule \vspace{-5pt}]

\begin{document}
\begin{center}
  \textbf{\Huge Samira Patel} \\\\ \vspace{2pt}
  ${header_contact}
\end{center}

\section{Experience}
\begin{itemize}[leftmargin=0.15in]
  \item \textbf{Northstar Logistics} -- Backend Engineer (Cork, Ireland, Mar 2023 -- Present)
  \begin{itemize}
    \item Designed order tracking endpoints in Go and PostgreSQL handling 18,000 daily shipments
    \item Reduced invoice batch runtime from 14 minutes to 3 minutes by rewriting reporting queries
    ${extra_bullet}
  \end{itemize}
\end{itemize}

\section{Education}
\begin{itemize}[leftmargin=0.15in]
  \item \textbf{University College Cork} -- BSc Computer Science (Sep 2019 -- May 2023)
\end{itemize}

\section{Skills}
Go, Python, PostgreSQL, Docker, Linux, Git, REST APIs
\end{document}
EOF
}

CONTACT_OK='\small Cork, Ireland \textbar{} samira.patel@example.org \textbar{} \href{https://github.com/samirapatel-dev}{github.com/samirapatel-dev}'

# 1. Clean green fixture must pass
CLEAN_TEX="$TMP_DIR/clean.tex"
CLEAN_PDF="$TMP_DIR/clean.pdf"
write_fixture "$CLEAN_TEX" "PAGES: 1" "a4paper" "$CONTACT_OK" ""

if ! OUT="$(bash "$CHECK_SCRIPT" "$CLEAN_TEX" 2>&1)"; then
  fail "clean A4 1-page fixture should pass, but failed: $OUT"
fi
if [[ ! -s "$CLEAN_PDF" ]]; then
  fail "clean fixture passed check.sh but did not produce $CLEAN_PDF"
fi

# 2. Wrong page count fixture must fail with page-count reason
WRONG_PAGES_TEX="$TMP_DIR/wrong-pages.tex"
write_fixture "$WRONG_PAGES_TEX" "PAGES: 2" "a4paper" "$CONTACT_OK" ""

set +e
OUT="$(bash "$CHECK_SCRIPT" "$WRONG_PAGES_TEX" 2>&1)"
RC=$?
set -e
if [[ $RC -eq 0 ]]; then
  fail "wrong page count fixture (% PAGES: 2 on 1-page PDF) unexpectedly passed"
fi
if ! printf '%s' "$OUT" | rg -qi "page"; then
  fail "wrong page count failure did not mention page count: $OUT"
fi

# 3. Letter size fixture must fail with A4/page-size reason
LETTER_TEX="$TMP_DIR/letter.tex"
write_fixture "$LETTER_TEX" "PAGES: 1" "letterpaper" "$CONTACT_OK" ""

set +e
OUT="$(bash "$CHECK_SCRIPT" "$LETTER_TEX" 2>&1)"
RC=$?
set -e
if [[ $RC -eq 0 ]]; then
  fail "Letter size fixture unexpectedly passed"
fi
if ! printf '%s' "$OUT" | rg -qi "a4|size|letter"; then
  fail "Letter size failure did not mention A4/page size: $OUT"
fi

# 4. Copied 5-word phrase from examples/arjun-cv.tex must fail with phrase reason
COPIED_TEX="$TMP_DIR/copied-phrase.tex"
write_fixture "$COPIED_TEX" "PAGES: 1" "a4paper" "$CONTACT_OK" '\item Fixed customer-reported defects in an AI support agent during rotation'

set +e
OUT="$(bash "$CHECK_SCRIPT" "$COPIED_TEX" 2>&1)"
RC=$?
set -e
if [[ $RC -eq 0 ]]; then
  fail "copied 5-word phrase fixture unexpectedly passed"
fi
if ! printf '%s' "$OUT" | rg -qi "copied|phrase|examples/arjun-cv"; then
  fail "copied phrase failure did not mention copied phrase: $OUT"
fi

# 5. Missing contact line fixture must fail with contact reason
NO_CONTACT_TEX="$TMP_DIR/no-contact.tex"
write_fixture "$NO_CONTACT_TEX" "PAGES: 1" "a4paper" '\small Cork, Ireland' ""

set +e
OUT="$(bash "$CHECK_SCRIPT" "$NO_CONTACT_TEX" 2>&1)"
RC=$?
set -e
if [[ $RC -eq 0 ]]; then
  fail "missing contact line fixture unexpectedly passed"
fi
if ! printf '%s' "$OUT" | rg -qi "contact"; then
  fail "missing contact line failure did not mention contact: $OUT"
fi

# 6. Non-existent input file must fail
set +e
OUT="$(bash "$CHECK_SCRIPT" "$TMP_DIR/does-not-exist.tex" 2>&1)"
RC=$?
set -e
if [[ $RC -eq 0 ]]; then
  fail "non-existent file unexpectedly passed"
fi

echo "PASS AC-002: check.sh passed clean fixture and rejected wrong page count, Letter size, copied 5-word phrase, missing contact line, and missing file"
