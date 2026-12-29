#!/usr/bin/env bash
# With no arguments fetch the three immutable test fixtures. Four paths reuse existing checkouts in the same order.
set -euo pipefail
app=$(cd "$(dirname "$0")/../.." && pwd -P)
# Go looks up overlays by working directory. Match Python's resolved paths even when the temporary directory is under a symlink such as /var on macOS.
tmp=$(mktemp -d)
tmp=$(cd "$tmp" && pwd -P)
trap 'rm -rf "${tmp:?}"' EXIT
proxy_pin=b2c84ac570716fd961a3c34e26c476109dd709cc
stock_tag=d7cf8b619c3f817540e4b9ec5761bf1eec1cf7b2 # v8.1.40
stock_head=464117343be915d95f9b3bdceb1242b075e45333

checkout() {
  local root=$1 repo=$2 ref=$3
  git init -q "$root"
  if [ "$repo" = pingdotgg/t3code ]; then
    git -C "$root" sparse-checkout set packages/contracts/src
  fi
  git -C "$root" remote add origin "https://github.com/$repo.git"
  git -C "$root" fetch --quiet --depth=1 --no-tags --filter=blob:none origin "$ref"
  git -C "$root" checkout --quiet --detach "$ref"
}

if [ "$#" = 0 ]; then
  proxy="$tmp/proxy"
  stock_app="$tmp/upstream"
  stock_proxy="$tmp/stock"
  checkout "$proxy" Mearman/CLIProxyAPI "$proxy_pin"
  checkout "$stock_app" pingdotgg/t3code "$stock_head"
  checkout "$stock_proxy" router-for-me/CLIProxyAPI "$stock_tag"
elif [ "$#" = 4 ]; then
  app=$(cd "$1" && pwd -P)
  proxy=$(cd "$2" && pwd -P)
  stock_app=$(cd "$3" && pwd -P)
  stock_proxy=$(cd "$4" && pwd -P)
else
  echo "Usage: $0 [application proxy upstream-application upstream-proxy]" >&2
  exit 2
fi
test "$(git -C "$stock_proxy" rev-parse HEAD)" = "$stock_tag"
test "$(git -C "$stock_app" rev-parse HEAD)" = "$stock_head"
for tree in "$app" "$proxy" "$stock_app" "$stock_proxy"; do
  git -C "$tree" diff --quiet HEAD
  git -C "$tree" show -s --format='%H %s' HEAD
done
export GOMAXPROCS=3 QUOTA_TMP="$tmp" STOCK_QUOTA_APP="$app"
export PATH="$app/node_modules/.bin:$PATH"
cd "$proxy"
go test -p 2 -count=1 ./internal/quota ./internal/sharedstate ./internal/usagesync ./internal/fleet ./sdk/cliproxy/auth -run 'Test(QuotaIdlePolling|WindowRates|Signals|Watermark|Workload|ActivityWorkloads|TrendSelection|Borrow|Fleet|FlushSurvives|HandleUsage)'
go test -p 2 -v -count=1 ./internal/api -run '^TestQuotaEndpoint$' >"$tmp/api.log" || { tail -60 "$tmp/api.log"; exit 1; }
sed -n 's/^.*quota-v1 \({.*}\)$/\1/p' "$tmp/api.log" >"$tmp/response.json"
test -s "$tmp/response.json"

cd "$app"
vp test run packages/contracts/src/settings.test.ts packages/shared/src/usageLimits.test.ts packages/shared/src/usageMerge.test.ts apps/server/src/usage/{UsageLimitSources,cliproxyApi,QuotaHistory,workload,usageAggregation,usageScanCache}.test.ts apps/server/src/persistence/ForkMigrations.test.ts
case_dir=$(mktemp -d "$app/apps/server/src/usage/matrix-XXXXXXXX")
trap 'rm -rf "${case_dir:?}" "${tmp:?}"' EXIT
export STOCK_QUOTA_TEST="$case_dir/stock.test.ts"
cp scripts/stock-quota/management.test.ts.in "$STOCK_QUOTA_TEST"

cd "$stock_proxy"
python3 - "$app" "$tmp" <<'PY'
from pathlib import Path
import json,sys
app,tmp=map(Path,sys.argv[1:])
dest=Path('internal/api/stock_matrix_test.go').resolve()
source=app/'scripts/stock-quota/management_test.go'
(tmp/'management-overlay.json').write_text(json.dumps({'Replace':{str(dest):str(source)}}))
PY
go test -v -count=1 -p 2 -overlay="$tmp/management-overlay.json" ./internal/api -run '^TestStockManagementWithApplication$' | tee "$tmp/stock-api.log"
grep -q 'PASS: TestStockManagementWithApplication' "$tmp/stock-api.log"
cd "$app/packages/contracts"
git -C "$stock_app" archive "$stock_head" packages/contracts/src | tar -x -C "$tmp"
ln -s "$PWD/node_modules" "$tmp/node_modules"
node --input-type=module <<'JS'
import * as Schema from "effect/Schema";
import {readFileSync,writeFileSync} from "node:fs";
import {strict as assert} from "node:assert";
import {workloadHeaders} from "../../apps/server/src/usage/workload.ts";
const dir=process.env.QUOTA_TMP;
const body=readFileSync(dir+"/response.json","utf8");
for(const root of [process.cwd(),dir+"/packages/contracts"]) {
  const {HttpQuotaResponse}=await import(root+"/src/providerUsageLimits.ts");
  const decoded=Schema.decodeUnknownSync(Schema.fromJsonString(HttpQuotaResponse))(body);
  assert.equal(decoded.version,1);
  assert.deepEqual(decoded.accounts[0].windows.map(w=>[w.kind,w.usedPercent]),[["session",25],["weekly",25]]);
  console.log(root===process.cwd()?"MearCode + fork":"stock t3code + fork","decoded v1");
}
const endpoint="https://gateway.example.org/v1";
const target={endpoint,repo:"X-Workload-Repo",project:"X-Workload-Project"};
const headers=workloadHeaders({target,projectId:"project"},endpoint,"/home/dev/Developer/org/repo");
assert.deepEqual(headers,{"X-Workload-Project":"project","X-Workload-Repo":"org/repo"});
writeFileSync(dir+"/headers.json",JSON.stringify(headers));
JS
for tree in "$proxy" "$stock_proxy"; do
  cd "$tree"
  python3 - "$proxy" "$tmp" <<'PY'
from pathlib import Path
import json,sys
source,tmp=map(Path,sys.argv[1:])
name=Path("internal/runtime/executor/workload_headers_test.go")
headers=json.loads((tmp/"headers.json").read_text())
test=(source/name).read_text()
(tmp/"headers_test.go").write_text(test)
for k,v in headers.items():
    assert f'incoming.Set("{k}", "{v}")' in test
(tmp/"overlay.json").write_text(json.dumps({"Replace":{str(name.resolve()):str(tmp/"headers_test.go")}}))
PY
  go test -v -count=1 -p 2 -overlay="$tmp/overlay.json" ./internal/runtime/executor -run '^TestNeutralWorkloadHeadersStayLocal$' | tee "$tmp/headers.log"
  grep -q 'PASS: TestNeutralWorkloadHeadersStayLocal' "$tmp/headers.log"
  go test -count=1 -p 2 ./sdk/cliproxy -run '^TestApplyModelPrefixes' -v | tee "$tmp/prefix.log"
  grep -q 'PASS: TestApplyModelPrefixes' "$tmp/prefix.log"
done
printf '%s\n' 'Both standalone suites, both v1 decoders, both request header builders and prefixed addressing passed.'
