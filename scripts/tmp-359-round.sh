# Runs the web check with the branch's newest scripts. With a wait, only when they changed within it.
set -u
before=$(git rev-parse FETCH_HEAD 2>/dev/null || git rev-parse HEAD)
end=$((SECONDS + $1))
while :; do
  git fetch -q --depth=1 origin tmp/n359-client-check
  [ "$1" = 0 ] || [ "$(git rev-parse FETCH_HEAD)" != "$before" ] && break
  [ $SECONDS -lt $end ] || { echo "no newer script"; exit 0; }
  sleep 15
done
git show FETCH_HEAD:scripts/tmp-359-web.ts > scripts/tmp-359-web.ts
rm -rf /srv/check/out && mkdir -p /srv/check/out
timeout -k 10 900 node scripts/tmp-359-web.ts 2>&1 | tee /srv/check/out/log.txt
