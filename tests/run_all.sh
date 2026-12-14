#!/usr/bin/env bash
# Runs every usability test. Exit 0 only if all suites pass.
cd "$(dirname "$0")/.." || exit 1
rc=0
for s in tests/test_syntax.sh tests/test_zero_cost.sh tests/test_dryrun.sh; do echo "== $s"; bash "$s" || rc=1; done
echo "== tests/test_docs.mjs"; node tests/test_docs.mjs || rc=1
[ $rc -eq 0 ] && echo "ALL SUITES PASSED" || echo "SOME SUITES FAILED"
exit $rc
