(cd apps/server && vp test run src/provider/CopilotSessionMove.test.ts) || exit 1
cp scripts/tmp-503/probe.test.ts apps/server/src/provider/Tmp503Probe.test.ts
cd apps/server && PROBE=copilot vp test run src/provider/Tmp503Probe.test.ts 2>&1; code=$?
ls -R /tmp/probe/home-b 2>/dev/null | head -60
echo "--- help"; true 2>&1 | head -40
echo "=====ROTATED"; rm -rf /tmp/probe && mkdir -p /tmp/probe
PROBE=copilot ROTATE=3000 vp test run src/provider/Tmp503Probe.test.ts 2>&1 | grep -E "session files|raw events|^(YES|NO )|=====" | cut -c1-900
exit $code
