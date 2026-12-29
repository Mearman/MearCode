# The reviewed code under the new tests: they reach the helper through `run` and `pid`, which it lacked.
import subprocess
old = "39c46efa3277a14f6c622303e6e0238b71cf6cbc"
subprocess.run("git checkout -q %s -- $(git diff --name-only %s HEAD -- apps packages | grep -v test)" % (old, old), shell=True, check=True)
p = "apps/server/src/process/isolatedFiles.ts"; s = open(p).read()
a = "  return {\n    files,\n    host: hostFunctions,\n"; assert s.count(a) == 1
s = s.replace(a, a + "    run: (call: any) => call({ files, host: hostFunctions }),\n    pid: () => helper?.process.pid,\n"); open(p, "w").write(s)
p = "apps/server/src/process/probeSlots.ts"; s = open(p).read()
a = "call.isolated(helper)"; assert s.count(a) == 1
s = s.replace(a, "(helper as any).run(call.isolated)"); open(p, "w").write(s)
