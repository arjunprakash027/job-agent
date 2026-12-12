#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
GROUND_SCRIPT="${1:-$REPO_ROOT/tests/lib/ground.mjs}"

fail() {
  echo "FAIL AC-003: $*" >&2
  exit 1
}

if [[ ! -f "$GROUND_SCRIPT" ]]; then
  fail "missing grounding checker at $GROUND_SCRIPT"
fi

if ! command -v node >/dev/null 2>&1; then
  fail "node is required to run $GROUND_SCRIPT"
fi

mkdir -p "$REPO_ROOT/tests/tmp"
TMP_DIR="$(mktemp -d "$REPO_ROOT/tests/tmp/ac-003-XXXXXX")"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

WS="$TMP_DIR/ws"
mkdir -p "$WS/profile"

cat > "$WS/profile/basics.md" <<'EOF'
- Name: Samira Patel [source: cv-2017.pdf]
- Location: Cork, Ireland [source: cv-2017.pdf]
- Email: samira.patel@example.org [source: cv-2017.pdf]
- GitHub: https://github.com/samirapatel-dev [source: cv-2017.pdf]
EOF

cat > "$WS/profile/experience.md" <<'EOF'
- Northstar Logistics — Backend Engineer, Cork, Ireland (Mar 2023 – Present) [source: cv-2017.pdf]
  - Designed order tracking endpoints in Go and PostgreSQL handling 18,000 daily shipments [source: cv-2017.pdf]
  - Reduced invoice batch runtime from 14 minutes to 3 minutes by rewriting reporting queries [source: cv-2017.pdf]
EOF

cat > "$WS/profile/education.md" <<'EOF'
- University College Cork — BSc Computer Science (Sep 2019 – May 2023) [source: cv-2017.pdf]
EOF

cat > "$WS/profile/skills.md" <<'EOF'
- Languages: Go, Python, SQL [source: cv-2017.pdf]
- Databases & Infrastructure: PostgreSQL, Docker, Linux, Git, REST APIs [source: cv-2017.pdf]
EOF

cat > "$WS/profile/answers.md" <<'EOF'
- Work authorisation: Eligible to work in Ireland and the EU without sponsorship [source: user-input]
- Earliest start: Immediately [source: user-input]
EOF

write_cv() {
  local out_path="$1"
  local company="$2"
  local role="$3"
  local dates="$4"
  local extra_bullet="$5"
  local extra_skill="$6"

  cat > "$out_path" <<EOF
% PAGES: 1
\documentclass[a4paper,11pt]{article}
\usepackage[empty]{fullpage}
\begin{document}
\begin{center}
  \textbf{\Huge Samira Patel} \\\\ \vspace{2pt}
  \small Cork, Ireland \textbar{} samira.patel@example.org \textbar{} \href{https://github.com/samirapatel-dev}{github.com/samirapatel-dev}
\end{center}

\section{Experience}
\resumeSubHeadingListStart
  \resumeSubheading{${company}}{Cork, Ireland}{${role}}{${dates}}
    \resumeItemListStart
      \resumeItem{Designed order tracking endpoints in Go and PostgreSQL handling 18,000 daily shipments}
      \resumeItem{Reduced invoice batch runtime from 14 minutes to 3 minutes by rewriting reporting queries}
      ${extra_bullet}
    \resumeItemListEnd
\resumeSubHeadingListEnd

\section{Education}
\resumeSubHeadingListStart
  \resumeSubheading{University College Cork}{Cork, Ireland}{BSc Computer Science}{Sep 2019 -- May 2023}
\resumeSubHeadingListEnd

\section{Technical Skills}
\begin{itemize}[leftmargin=0.15in, label={}]
  \normalsize{\item{
    \textbf{Languages}{: Go, Python, SQL} \\\\
    \textbf{Infrastructure}{: PostgreSQL, Docker, Linux, Git, REST APIs${extra_skill}}
  }}
\end{itemize}
\end{document}
EOF
}

CLEAN_CV="$TMP_DIR/clean.tex"
CLEAN_ANSWERS="$TMP_DIR/clean-answers.md"
CLEAN_COVER="$TMP_DIR/clean-cover.md"

write_cv "$CLEAN_CV" "Northstar Logistics" "Backend Engineer" "Mar 2023 -- Present" "" ""

cat > "$CLEAN_ANSWERS" <<'EOF'
Q: Are you authorised to work in Ireland?
A: Eligible to work in Ireland and the EU without sponsorship.

Q: Describe your backend experience.
A: At Northstar Logistics since Mar 2023, I built Go and PostgreSQL services handling 18,000 daily shipments.
Current Employer: Northstar Logistics
Current Title: Backend Engineer
EOF

cat > "$CLEAN_COVER" <<'EOF'
Hello hiring team,

I am a Backend Engineer working with Go, Python, PostgreSQL, and Docker since Mar 2023.
I reduced invoice batch runtime from 14 minutes to 3 minutes and enjoy building reliable REST APIs.

Best regards,
Samira Patel
EOF

# 1. Grounded green fixture (cv.tex + answers.md + cover.md) must pass
if ! OUT="$(node "$GROUND_SCRIPT" "$WS" "$CLEAN_CV" "$CLEAN_ANSWERS" "$CLEAN_COVER" 2>&1)"; then
  fail "grounded fixture should exit 0, but failed: $OUT"
fi

# 2. Invented skill ("Kubernetes") must fail and name Kubernetes
BAD_SKILL_CV="$TMP_DIR/bad-skill.tex"
write_cv "$BAD_SKILL_CV" "Northstar Logistics" "Backend Engineer" "Mar 2023 -- Present" \
  '\resumeItem{Deployed microservices to Kubernetes clusters across regions}' ""

set +e
OUT="$(node "$GROUND_SCRIPT" "$WS" "$BAD_SKILL_CV" 2>&1)"
RC=$?
set -e
if [[ $RC -eq 0 ]]; then
  fail "invented skill (Kubernetes) fixture unexpectedly passed"
fi
if ! printf '%s' "$OUT" | rg -qi "Kubernetes"; then
  fail "invented skill failure did not name Kubernetes: $OUT"
fi

# 2b. Stretch skills: a declared stretch skill passes; a stretch line never grounds numbers or employers
mkdir -p "$TMP_DIR/stretch-ok" "$TMP_DIR/stretch-bad"
cp "$BAD_SKILL_CV" "$TMP_DIR/stretch-ok/cv.tex"
printf 'stretch: Kubernetes (close to Docker)\n' > "$TMP_DIR/stretch-ok/notes.md"
if ! OUT="$(node "$GROUND_SCRIPT" "$WS" "$TMP_DIR/stretch-ok/cv.tex" 2>&1)"; then
  fail "declared stretch skill (Kubernetes) should pass: $OUT"
fi
write_cv "$TMP_DIR/stretch-bad/cv.tex" "Fakecorp Systems" "Backend Engineer" "Mar 2023 -- Present" \
  '\resumeItem{Cut latency 40% with Kubernetes autoscaling}' ""
printf 'stretch: Kubernetes (close to Docker), Fakecorp Systems, 40%%\n' > "$TMP_DIR/stretch-bad/notes.md"
set +e
OUT="$(node "$GROUND_SCRIPT" "$WS" "$TMP_DIR/stretch-bad/cv.tex" 2>&1)"
RC=$?
set -e
[[ $RC -ne 0 ]] || fail "stretch line wrongly grounded an invented employer/number"
printf '%s' "$OUT" | rg -q "40" || fail "stretch-bad failure did not name the number 40%: $OUT"
printf '%s' "$OUT" | rg -qi "Fakecorp" || fail "stretch-bad failure did not name the employer: $OUT"

# 3. Invented number ("cut latency 40%") must fail and name 40%
BAD_NUM_CV="$TMP_DIR/bad-number.tex"
write_cv "$BAD_NUM_CV" "Northstar Logistics" "Backend Engineer" "Mar 2023 -- Present" \
  '\resumeItem{Optimised database indexes and cut latency 40\%}' ""

set +e
OUT="$(node "$GROUND_SCRIPT" "$WS" "$BAD_NUM_CV" 2>&1)"
RC=$?
set -e
if [[ $RC -eq 0 ]]; then
  fail "invented number (40%) fixture unexpectedly passed"
fi
if ! printf '%s' "$OUT" | rg -q "40%"; then
  fail "invented number failure did not name 40%: $OUT"
fi

# 4. Wrong date (Jan 2021, and also verify [source: cv-2017.pdf] does not ground 2017)
BAD_DATE_CV="$TMP_DIR/bad-date.tex"
write_cv "$BAD_DATE_CV" "Northstar Logistics" "Backend Engineer" "Jan 2021 -- Present" "" ""

set +e
OUT="$(node "$GROUND_SCRIPT" "$WS" "$BAD_DATE_CV" 2>&1)"
RC=$?
set -e
if [[ $RC -eq 0 ]]; then
  fail "wrong date (Jan 2021) fixture unexpectedly passed"
fi
if ! printf '%s' "$OUT" | rg -qi "Jan 2021"; then
  fail "wrong date failure did not name Jan 2021: $OUT"
fi

BAD_SOURCE_DATE_CV="$TMP_DIR/bad-source-date.tex"
write_cv "$BAD_SOURCE_DATE_CV" "Northstar Logistics" "Backend Engineer" "Mar 2017 -- Present" "" ""

set +e
OUT="$(node "$GROUND_SCRIPT" "$WS" "$BAD_SOURCE_DATE_CV" 2>&1)"
RC=$?
set -e
if [[ $RC -eq 0 ]]; then
  fail "date from [source: cv-2017.pdf] should not ground Mar 2017"
fi
if ! printf '%s' "$OUT" | rg -qi "Mar 2017"; then
  fail "source-tag leak failure did not name Mar 2017: $OUT"
fi

# 5. Invented employer must fail and name the employer
BAD_EMP_CV="$TMP_DIR/bad-employer.tex"
write_cv "$BAD_EMP_CV" "Globex Systems" "Backend Engineer" "Mar 2023 -- Present" "" ""

set +e
OUT="$(node "$GROUND_SCRIPT" "$WS" "$BAD_EMP_CV" 2>&1)"
RC=$?
set -e
if [[ $RC -eq 0 ]]; then
  fail "invented employer (Globex Systems) fixture unexpectedly passed"
fi
if ! printf '%s' "$OUT" | rg -qi "Globex Systems"; then
  fail "invented employer failure did not name Globex Systems: $OUT"
fi

# 6. Invented title must fail and name the title
BAD_TITLE_CV="$TMP_DIR/bad-title.tex"
write_cv "$BAD_TITLE_CV" "Northstar Logistics" "Staff Backend Engineer" "Mar 2023 -- Present" "" ""

set +e
OUT="$(node "$GROUND_SCRIPT" "$WS" "$BAD_TITLE_CV" 2>&1)"
RC=$?
set -e
if [[ $RC -eq 0 ]]; then
  fail "invented title (Staff Backend Engineer) fixture unexpectedly passed"
fi
if ! printf '%s' "$OUT" | rg -qi "Staff Backend Engineer"; then
  fail "invented title failure did not name Staff Backend Engineer: $OUT"
fi

# 7. Invented claims in answers.md and cover.md must fail and name them
BAD_ANSWERS="$TMP_DIR/bad-answers.md"
cat > "$BAD_ANSWERS" <<'EOF'
Q: What infrastructure tools do you use?
A: I manage cloud deployments with Terraform and Docker.
EOF

BAD_COVER="$TMP_DIR/bad-cover.md"
cat > "$BAD_COVER" <<'EOF'
I improved system throughput by 75% using Go.
EOF

set +e
OUT="$(node "$GROUND_SCRIPT" "$WS" "$CLEAN_CV" "$BAD_ANSWERS" "$BAD_COVER" 2>&1)"
RC=$?
set -e
if [[ $RC -eq 0 ]]; then
  fail "invented claims in answers.md/cover.md unexpectedly passed"
fi
if ! printf '%s' "$OUT" | rg -qi "Terraform"; then
  fail "answers.md failure did not name Terraform: $OUT"
fi
if ! printf '%s' "$OUT" | rg -q "75%"; then
  fail "cover.md failure did not name 75%: $OUT"
fi

# 8. Missing file / invalid workspace must fail
set +e
OUT="$(node "$GROUND_SCRIPT" "$TMP_DIR/missing-ws" "$CLEAN_CV" 2>&1)"
RC=$?
set -e
if [[ $RC -eq 0 ]]; then
  fail "missing workspace unexpectedly passed"
fi

echo "PASS AC-003: ground.mjs passed grounded fixture and rejected invented skill (Kubernetes), invented number (40%), wrong date, invented employer, invented title, and ungrounded answers/cover claims"
