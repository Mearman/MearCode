cp scripts/tmp-503/probe.test.ts apps/server/src/provider/Tmp503Probe.test.ts
cd apps/server && PROBE=opencode2 vp test run src/provider/Tmp503Probe.test.ts 2>&1; code=$?
ls -R /tmp/probe/home-b 2>/dev/null | head -60
echo "--- help"; opencode2 session --help; opencode2 session delete --help 2>&1 | head -40
exit $code
