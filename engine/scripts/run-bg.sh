#!/bin/sh
# usage: run-bg.sh <logfile> <seconds> <command...>   (runs detached from the shell; writes "exit N" at the end)
LOG="$1"; SECS="$2"; shift 2
cd "$(dirname "$0")/.." || exit 1
: > "$LOG"
nohup sh -c "timeout $SECS $* > '$LOG' 2>&1; echo \"exit \$?\" >> '$LOG'" > /dev/null 2>&1 &
echo "started: $*"
