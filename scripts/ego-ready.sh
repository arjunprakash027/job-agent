#!/bin/sh
command -v ego-browser >/dev/null 2>&1 && exit 0
[ -d "/Applications/ego lite.app" ] && exit 0
[ -d "$HOME/Applications/ego lite.app" ] && exit 0
exit 1
