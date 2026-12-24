"""Run a T3 server with the real Claude Code and Codex CLIs against a stand-in model API, and report which messages made a skill or command body reach the model. Argument: the t3code checkout."""
import json, os, subprocess, sys, tempfile, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

repo = os.path.abspath(sys.argv[1])
requests: list[str] = []

def sse(events):
    return "".join(f"event: {name}\ndata: {json.dumps(dict(data, type=name))}\n\n" for name, data in events).encode()

def anthropic_stream():
    message = {"id": "msg_1", "type": "message", "role": "assistant", "model": "claude-haiku-4-5", "content": [], "stop_reason": None, "stop_sequence": None, "usage": {"input_tokens": 1, "output_tokens": 1}}
    return sse([("message_start", {"message": message}), ("content_block_start", {"index": 0, "content_block": {"type": "text", "text": ""}}), ("content_block_delta", {"index": 0, "delta": {"type": "text_delta", "text": "ok"}}), ("content_block_stop", {"index": 0}), ("message_delta", {"delta": {"stop_reason": "end_turn", "stop_sequence": None}, "usage": {"output_tokens": 1}}), ("message_stop", {})])

def responses_stream():
    item = {"type": "message", "role": "assistant", "id": "msg_1", "content": [{"type": "output_text", "text": "ok"}]}
    usage = {"input_tokens": 1, "input_tokens_details": None, "output_tokens": 1, "output_tokens_details": None, "total_tokens": 2}
    return sse([("response.created", {"response": {"id": "resp_1"}}), ("response.output_item.done", {"output_index": 0, "item": item}), ("response.completed", {"response": {"id": "resp_1", "usage": usage}})])

class Api(BaseHTTPRequestHandler):
    def reply(self, body, kind="application/json"):
        self.send_response(200)
        self.send_header("content-type", kind)
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self.reply(b'{"data":[],"models":[]}')

    def do_POST(self):
        raw = self.rfile.read(int(self.headers.get("content-length", 0)))
        if self.headers.get("content-encoding"):
            raise SystemExit("compressed request body")
        text = raw.decode("utf-8", "replace")
        path = self.path.split("?")[0]
        if path.endswith("/count_tokens"):
            return self.reply(b'{"input_tokens":1}')
        requests.append(text)
        if path.endswith("/responses"):
            return self.reply(responses_stream(), "text/event-stream")
        if '"stream":true' in text.replace(" ", ""):
            return self.reply(anthropic_stream(), "text/event-stream")
        self.reply(json.dumps({"id": "msg_2", "type": "message", "role": "assistant", "model": "claude-haiku-4-5", "content": [{"type": "text", "text": "ok"}], "stop_reason": "end_turn", "usage": {"input_tokens": 1, "output_tokens": 1}}).encode())

    def log_message(self, *args):
        pass

api = ThreadingHTTPServer(("127.0.0.1", 0), Api)
threading.Thread(target=api.serve_forever, daemon=True).start()
url = f"http://127.0.0.1:{api.server_port}"

root = tempfile.mkdtemp(prefix="t3-e2e-")
home, base, project, codex_home = (os.path.join(root, n) for n in ("home", "t3", "project", "codex"))

def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    open(path, "w").write(text)

skill = "---\nname: t3probe\ndescription: A probe skill.\n---\nPINEAPPLE-SKILL-BODY\n"
write(f"{home}/.claude/skills/t3probe/SKILL.md", skill)
write(f"{codex_home}/skills/t3probe/SKILL.md", skill)
write(f"{project}/.claude/commands/t3cmd.md", "---\ndescription: A probe command.\n---\nPINEAPPLE-CMD-BODY\n")
write(f"{codex_home}/config.toml", f'model = "gpt-6.3-astra"\nmodel_provider = "standin"\n\n[model_providers.standin]\nname = "standin"\nbase_url = "{url}/v1"\nwire_api = "responses"\nenv_key = "STANDIN_KEY"\n')
subprocess.run(["git", "init", "-q", project], check=True)
subprocess.run(["git", "-C", project, "-c", "user.name=rig", "-c", "user.email=rig@example.com", "commit", "-q", "--allow-empty", "-m", "init"], check=True)

env = {**os.environ, "HOME": home, "CODEX_HOME": codex_home, "STANDIN_KEY": "not-a-key", "ANTHROPIC_BASE_URL": url, "ANTHROPIC_API_KEY": "not-a-key", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1", "T3CODE_PORT": "37999"}
cli = ["node", f"{repo}/apps/server/src/bin.ts"]
log = open(f"{root}/server.log", "w")
server = subprocess.Popen(cli + ["serve", "--base-dir", base, "--no-browser"], cwd=project, env=env, stdout=log, stderr=subprocess.STDOUT)

def t3(*args, timeout=180):
    done = subprocess.run(cli + list(args) + ["--base-dir", base], cwd=project, env=env, capture_output=True, text=True, timeout=timeout)
    if done.returncode != 0:
        print(open(f"{root}/server.log").read()[-4000:])
        raise SystemExit(f"t3 {' '.join(args)} failed: {done.stderr[-1500:]} {done.stdout[-500:]}")
    return done.stdout.strip()

for _ in range(60):
    time.sleep(2)
    probe = subprocess.run(cli + ["project", "add", project, "--base-dir", base], cwd=project, env=env, capture_output=True, text=True, timeout=120)
    if probe.returncode == 0:
        break
else:
    print(open(f"{root}/server.log").read()[-4000:])
    raise SystemExit(f"server did not take the project: {probe.stderr[-800:]}")

CLAUDE = ["--provider", "claudeAgent", "--model", "claude-haiku-4-5"]
CODEX = ["--provider", "codex", "--model", "gpt-6.3-astra"]
results = []

def case(label, flags, token, opening, follow, marker):
    started = json.loads(t3("thread", "start", ".", opening, *flags, "--wait", "--json"))
    if follow is not None:
        t3("thread", "send", started["threadId"], follow, "--wait")
    time.sleep(2)
    mine = [r for r in requests if token in r]
    seen = any(marker in r for r in mine)
    pointer = any("t3_thread_read {" in r or 't3_thread_read {\\"' in r for r in mine)
    typed = follow if follow is not None else opening
    verbatim = any(typed.split(" ")[0] in r for r in mine)
    results.append((label, len(mine), seen))
    for r in mine:
        at = r.find(marker)
        if at >= 0:
            print("    context:", repr(r[max(0, at - 160):at + len(marker)]), flush=True)
            break
    last = mine[-1] if mine else ""
    at = last.rfind(typed.split(" ")[0])
    if follow is not None and at >= 0:
        print("    last mention of what was typed:", repr(last[max(0, at - 170):at + 40]), flush=True)
    print(f"RESULT | {label:44} | requests {len(mine):2} | body reached the model: {str(seen):5} | sent as pointer: {pointer}", flush=True)

try:
    case("claude control: opening message $skill", CLAUDE, "tok-a", "open tok-a $t3probe", None, "PINEAPPLE-SKILL-BODY")
    case("claude: agent sends $skill to the thread", CLAUDE, "tok-b", "open tok-b", "please $t3probe now", "PINEAPPLE-SKILL-BODY")
    case("claude: agent sends a custom /command", CLAUDE, "tok-c", "open tok-c", "/t3cmd", "PINEAPPLE-CMD-BODY")
    case("codex control: opening message $skill", CODEX, "tok-d", "open tok-d $t3probe", None, "PINEAPPLE-SKILL-BODY")
    case("codex: agent sends $skill to the thread", CODEX, "tok-e", "open tok-e", "please $t3probe now", "PINEAPPLE-SKILL-BODY")
finally:
    server.terminate()
    if len(results) < 5:
        print(open(f"{root}/server.log").read()[-6000:])
    api.shutdown()
if any(count == 0 for _, count, _ in results):
    raise SystemExit("a case sent no request to the stand-in API, so it proves nothing")
