#!/bin/bash
# 건축ON 검사 한 번에 돌리기:  bash tests/run.sh   (node 와 python playwright 가 필요)
cd "$(dirname "$0")" || exit 1
node tguard.js || exit 1
node tpay.js || exit 1
for t in tflow.py tflow2.py ttabs.py; do
  pkill -f "node srv.js" 2>/dev/null; sleep 0.3; (PORT=8765 node srv.js > /tmp/kon-srv.log 2>&1 &); sleep 1
  python3 "$t" 2>&1 | tail -3 | grep -q "통과" && echo "$t 통과" || { echo "$t 실패"; python3 "$t" 2>&1 | tail -15; pkill -f "node srv.js"; exit 1; }
done
pkill -f "node srv.js" 2>/dev/null; echo "모든 검사 통과"
