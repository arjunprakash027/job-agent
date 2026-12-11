#!/usr/bin/env bash
# Prints one line per prerequisite: "ok <tool> <path>" or "missing <tool>". Exit 0 if all required tools exist.
set -u
rc=0
check() { local p; p="$(command -v "$1" 2>/dev/null)"; if [[ -n "$p" ]]; then echo "ok $1 $p"; else echo "missing $1"; rc=1; fi; }
check git
if command -v tectonic >/dev/null 2>&1; then check tectonic; else check pdflatex; fi
check pdftotext
check pdfinfo
check security
check ego-browser
check node
exit $rc
