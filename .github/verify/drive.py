"""Throwaway: walk the chat tab checklist on an iOS simulator and keep a screenshot and accessibility tree of every step."""

import json
import os
import re
import subprocess
import sys
import time
import traceback
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path.cwd()
APP = sys.argv[1]
OUT = ROOT / "verify-out"
TMP = Path(os.environ["RUNNER_TEMP"])
SERVER = "http://127.0.0.1:13773"
BUNDLE = {"expo": "com.t3tools.t3code.dev", "nitro": "com.t3tools.nitrotrial.dev"}[APP]
THREADS = {"Alpha": "multi-turn", "Bravo": "command-output", "Charlie": "question", "Delta": "approval"}

udid = ""
step = 0


def note(text: str) -> None:
    print(text, flush=True)
    with (OUT / "notes.txt").open("a") as handle:
        handle.write(text + "\n")


def sh(*args: str, check: bool = True, timeout: int = 120) -> str:
    done = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
    if check and done.returncode != 0:
        raise RuntimeError(f"{args[0]} {args[1] if len(args) > 1 else ''} failed: {done.stderr[-400:]}")
    return done.stdout


def axe(*args: str) -> str:
    return sh("axe", *args, "--udid", udid)


def describe_ui() -> object:
    # A slow runner can miss AXe's own deadline for the first reads.
    for turn in range(6):
        try:
            return json.loads(axe("describe-ui"))
        except (RuntimeError, subprocess.TimeoutExpired):
            if turn == 5:
                raise
            time.sleep(15)
    raise AssertionError("unreachable")


def nodes() -> list[dict[str, object]]:
    found: list[dict[str, object]] = []

    def walk(node: object) -> None:
        if isinstance(node, list):
            for child in node:
                walk(child)
        elif isinstance(node, dict):
            found.append(node)
            walk(node.get("children", []))

    walk(describe_ui())
    return found


def label(node: dict[str, object]) -> str:
    return str(node.get("AXLabel") or node.get("AXValue") or node.get("title") or "")


def frame(node: dict[str, object]) -> tuple[float, float, float, float]:
    box = node.get("frame")
    assert isinstance(box, dict)
    return float(box["x"]), float(box["y"]), float(box["width"]), float(box["height"])


def find(pattern: str) -> list[dict[str, object]]:
    return [n for n in nodes() if re.search(pattern, label(n)) and frame(n)[2] > 0]


def describe(found: list[dict[str, object]]) -> str:
    return "; ".join(f"{label(n)[:60]!r} {n.get('type')} @{tuple(round(v) for v in frame(n))}" for n in found)


def wait(pattern: str, seconds: int = 60) -> list[dict[str, object]]:
    end = time.time() + seconds
    while time.time() < end:
        found = find(pattern)
        if found:
            return found
        time.sleep(3)
    raise RuntimeError(f"nothing matched {pattern!r}")


def tap_node(node: dict[str, object]) -> None:
    x, y, w, h = frame(node)
    axe("tap", "-x", str(round(x + w / 2)), "-y", str(round(y + h / 2)))
    time.sleep(2.5)


def tap(pattern: str, pick: str = "first", seconds: int = 30) -> None:
    found = wait(pattern, seconds)
    order = {
        "first": found[0],
        "left": min(found, key=lambda n: frame(n)[0]),
        "right": max(found, key=lambda n: frame(n)[0]),
        "bottom": max(found, key=lambda n: frame(n)[1]),
    }
    tap_node(order[pick])


def longpress(node: dict[str, object]) -> None:
    x, y, w, h = frame(node)
    axe("touch", "-x", str(round(x + w / 2)), "-y", str(round(y + h / 2)), "--down", "--up", "--delay", "1.2")
    time.sleep(3)


def shot(name: str) -> None:
    global step
    step += 1
    base = OUT / f"{step:02d}-{name}"
    sh("xcrun", "simctl", "io", udid, "screenshot", f"{base}.png")
    try:
        tree = nodes()
        Path(f"{base}.txt").write_text(
            "\n".join(f"{n.get('type')} @{tuple(round(v) for v in frame(n))} {label(n)!r}" for n in tree if label(n))
        )
    except Exception as error:  # the screenshot is still worth keeping
        note(f"tree failed at {name}: {error}")


def attempt(name: str, action) -> None:
    note(f"--- {name}")
    try:
        action()
        note(f"OK {name}")
    except Exception as error:
        note(f"FAIL {name}: {error}")
        traceback.print_exc()
        try:
            shot(f"fail-{name}")
        except Exception as inner:
            note(f"no screenshot: {inner}")


# --- setup ---------------------------------------------------------------


def background(args: list[str], log: str, cwd: Path = ROOT, env: dict[str, str] | None = None) -> None:
    subprocess.Popen(args, cwd=cwd, env={**os.environ, **(env or {})}, stdout=(TMP / log).open("w"), stderr=subprocess.STDOUT)


class Stay(urllib.request.HTTPRedirectHandler):
    """The dev server redirects to a web client that is not running here, so a redirect is an answer."""

    def redirect_request(self, *args: object) -> None:
        return None


def reachable(url: str, seconds: int) -> None:
    end = time.time() + seconds
    opener = urllib.request.build_opener(Stay)
    while time.time() < end:
        try:
            opener.open(url, timeout=20).read(1)
            return
        except urllib.error.HTTPError:
            return
        except Exception:
            time.sleep(3)
    raise RuntimeError(f"{url.split('?')[0]} never answered")


def cli(*args: str) -> str:
    return sh("node", "apps/server/src/bin.ts", *args, "--base-dir", ".t3", timeout=240)


def start_backend() -> None:
    background(["node", "scripts/dev-runner.ts", "dev:server", "--home-dir", ".t3"], "server.log", env={"T3CODE_PORT_OFFSET": "0"})
    try:
        reachable(SERVER, 900)
    except RuntimeError:
        lines = (TMP / "server.log").read_text(errors="replace").splitlines()
        note("server log:\n" + "\n".join(line[:300] for line in lines[-40:] if not re.search(r"(?i)token|pair", line)))
        raise
    demo = TMP / "demo"
    demo.mkdir()
    sh("git", "-C", str(demo), "init", "-q", "-b", "main")
    (demo / "README.md").write_text("# Demo\n")
    sh("git", "-C", str(demo), "add", "README.md")
    sh("git", "-C", str(demo), "-c", "user.name=Demo", "-c", "user.email=demo@example.com", "commit", "-qm", "chore: demo")
    # The CLI finds the server by its runtime record, which appears a while after the port answers.
    for turn in range(60):
        try:
            cli("thread", "list")
        except RuntimeError as error:
            # Any other complaint, such as an unknown project, means the server was found.
            if "No running" in str(error):
                if turn == 59:
                    raise
                time.sleep(10)
                continue
        break
    cli("project", "add", str(demo))
    for name, model in THREADS.items():
        note(f"seeding {name}")
        cli("thread", "start", str(demo), f"{name} thread", "--title", f"{name} thread", "--provider", "devReplay", "--model", model, "--local")
        time.sleep(4)


def metro_url() -> str:
    if APP == "expo":
        background(["vp", "run", "dev:client", "--port", "8090"], "metro.log", ROOT / "apps/mobile", {"CI": "1", "EXPO_NO_METRO_LAZY": "1"})
        reachable("http://127.0.0.1:8090/status", 240)
        reachable("http://127.0.0.1:8090/apps/mobile/index.bundle?platform=ios&dev=true&minify=false", 900)
        return "http://127.0.0.1:8090"
    background(["vp", "run", "start"], "metro.log", ROOT / "apps/mobile-nitro", {"CI": "1"})
    end = time.time() + 600
    while time.time() < end:
        found = re.search(r"https?://(?:localhost|127\.0\.0\.1|[\d.]+):(\d+)", (TMP / "metro.log").read_text(errors="replace"))
        if found:
            note(f"nitro dev server port {found.group(1)}")
            return f"http://127.0.0.1:{found.group(1)}"
        time.sleep(5)
    raise RuntimeError("the nitro dev server printed no address")


def device(pattern: str) -> str:
    listed = json.loads(sh("xcrun", "simctl", "list", "devices", "available", "-j"))["devices"]
    choices = [
        (runtime, entry)
        for runtime, entries in listed.items()
        if "iOS-27" in runtime
        for entry in entries
        if re.search(pattern, entry["name"])
    ]
    if not choices:
        raise RuntimeError(f"no simulator matches {pattern}: " + ", ".join(e["name"] for es in listed.values() for e in es))
    runtime, entry = sorted(choices, key=lambda c: (c[0], c[1]["name"]))[-1]
    note(f"device: {entry['name']} {runtime.split('.')[-1]}")
    return entry["udid"]


def dismiss() -> None:
    for _ in range(4):
        found = find(r"^(Open|Continue|Don’t Allow|Don't Allow|Not Now)$")
        if not found:
            return
        tap_node(found[0])


def pair_url() -> str:
    text = cli("auth", "pairing", "create", "--base-url", SERVER, "--ttl", "30m", "--label", "verify")
    found = re.search(r"Pair URL: (\S+)", text)
    if not found:
        raise RuntimeError("no pair URL")
    return found.group(1)


def openurl(url: str) -> None:
    # Output is discarded: a pairing link carries a one-time token.
    subprocess.run(["xcrun", "simctl", "openurl", udid, url], capture_output=True, timeout=60)
    time.sleep(6)
    dismiss()


def launch(metro: str) -> None:
    if APP == "expo":
        openurl("t3code-dev://expo-development-client/?url=" + urllib.parse.quote(metro, safe="") + "&disableAutoLaunch=1&disableFab=1")
    else:
        sh("xcrun", "simctl", "launch", "--terminate-running-process", udid, BUNDLE, "-NitroUIDevServerURL", metro, timeout=120)
        time.sleep(20)
        dismiss()
        # The first bundle can outlast the app's request timeout; asking again finds it built.
        for _ in range(8):
            if not find(r"^Dev Server(s| Error)$"):
                break
            row_for_server = find(r"^mobile-nitro")
            if row_for_server:
                tap_node(row_for_server[0])
            time.sleep(45)
        if find(r"^Dev Server(s| Error)$"):
            raise RuntimeError("the app never loaded from its dev server")
    time.sleep(20)
    dismiss()


def pair() -> None:
    url = pair_url()
    if APP == "expo":
        openurl("t3code-dev://connections/new?pairingUrl=" + urllib.parse.quote(url, safe="") + "&autoConnect=1")
    else:
        shot("before-pairing")
        tap(r"(?i)add environment|connect|pair")
        shot("pairing-sheet")
        tap(r"(?i)^address|pairing (url|link)|host")
        subprocess.run(["axe", "type", url, "--udid", udid], capture_output=True, timeout=120)
        time.sleep(2)
        tap(r"(?i)^(checkmark|add|save|done|connect|pair)$", "right")
    wait(r"Alpha thread", 180)


def boot(pattern: str, metro: str) -> None:
    global udid
    udid = device(pattern)
    sh("xcrun", "simctl", "boot", udid, check=False)
    sh("xcrun", "simctl", "bootstatus", udid, "-b", timeout=600)
    # AXe must not read accessibility before the displays exist, or it stops working until a reboot.
    end = time.time() + 600
    while subprocess.run(["axe", "displays", "--udid", udid], capture_output=True, timeout=120).returncode != 0:
        if time.time() > end:
            raise RuntimeError("the simulator never reported a display")
        time.sleep(5)
    time.sleep(90)
    apps = sorted((Path.home() / ".cache/t3code/native-clients/artifacts/ios").rglob("*.app"), key=lambda p: p.stat().st_mtime)
    app = [p for p in apps if p.name == ("T3CodeDev.app" if APP == "expo" else "ReactNitro.app")][-1]
    sh("xcrun", "simctl", "install", udid, str(app), timeout=600)
    # Every scenario needs a loaded, paired app, so a failure here ends this device.
    try:
        launch(metro)
        shot("launched")
        pair()
    finally:
        shot("home")


# --- scenarios -----------------------------------------------------------


def row(name: str) -> None:
    tap(rf"^{name} thread", "left")


def tabs() -> list[dict[str, object]]:
    """Nodes that look like a chat tab: a thread's name, low on the screen or marked as a tab."""
    return [n for n in find(r"^(Alpha|Bravo|Charlie|Delta) thread(, [\w ]+)*$") if frame(n)[3] < 50 and frame(n)[2] < 230]


def chat_menu() -> None:
    if find(r"^Open chats$"):
        tap(r"^Open chats$", "right")
    else:
        tap(r"^Git controls$", "right")


def open_tab(name: str) -> None:
    chat_menu()
    shot(f"menu-for-{name}")
    tap(r"^Open in new tab")
    shot(f"picker-for-{name}")
    tap(rf"^{name} thread", "right")
    time.sleep(3)


def tab(name: str) -> dict[str, object]:
    found = [n for n in tabs() if label(n).startswith(name)]
    if not found:
        raise RuntimeError(f"no tab for {name}; tabs: {describe(tabs())}")
    return max(found, key=lambda n: frame(n)[1])


def tab_action(name: str, action: str) -> None:
    longpress(tab(name))
    shot(f"tab-menu-{name}")
    tap(rf"^{action}$")
    time.sleep(2)


def card(tag: str) -> None:
    def expanded() -> None:
        tap_node(tab("Charlie"))
        time.sleep(3)
        shot(f"card-expanded-{tag}")
        note("card: " + describe(find(r"Should this fixture|Submit answer|Dismiss without answering|Collapse user input")))
        note("tabs with the card open: " + describe(tabs()))

    def collapsed() -> None:
        tap(r"^Collapse user input$", "right")
        shot(f"card-collapsed-{tag}")
        note("tabs with the card collapsed: " + describe(tabs()))
        tap(r"(?i)^(expand user input|show question|answer)", "right", 10)
        shot(f"card-reopened-{tag}")

    attempt(f"card-expanded-{tag}", expanded)
    attempt(f"card-collapsed-{tag}", collapsed)


def ipad(metro: str) -> None:
    boot(r"^iPad Pro 11-inch", metro)
    attempt("open-alpha", lambda: row("Alpha"))
    shot("alpha")
    for name in ["Delta", "Bravo", "Charlie"]:
        attempt(f"open-tab-{name}", lambda name=name: open_tab(name))
    shot("tabs-list-open")
    note("tabs (list open): " + describe(tabs()))
    attempt("switch-to-delta", lambda: tap_node(tab("Delta")))
    shot("switched-to-delta")
    card("single")

    def restart() -> None:
        sh("xcrun", "simctl", "terminate", udid, BUNDLE, check=False)
        launch(metro)
        shot("after-relaunch")
        row("Alpha")
        time.sleep(4)
        shot("tabs-after-restart")
        note("tabs after restart: " + describe(tabs()))

    attempt("restart", restart)
    attempt("close-delta", lambda: tab_action("Delta", "Close"))
    shot("closed-delta")

    def reopen() -> None:
        chat_menu()
        shot("menu-with-reopen")
        tap(r"^Reopen closed chat$")
        shot("reopened")
        note("tabs after reopen: " + describe(tabs()))

    attempt("reopen", reopen)
    attempt("hide-list", lambda: tap(r"(?i)^(hide sidebar|toggle sidebar)"))
    shot("list-hidden")
    attempt("split-right", lambda: tab_action("Bravo", "Split right"))
    shot("split")
    attempt("move-to-pane", lambda: tab_action("Charlie", "Move to pane 2"))
    shot("moved-to-pane-2")
    card("split")

    def keys() -> None:
        # Cmd+Option+] as HID usages: left command, left option, right bracket.
        for turn in range(1, 5):
            axe("key-combo", "--modifiers", "227,226", "--key", "48")
            time.sleep(3)
            shot(f"cmd-option-bracket-{turn}")

    attempt("keys", keys)
    sh("xcrun", "simctl", "shutdown", udid)


def iphone(metro: str) -> None:
    boot(r"^iPhone 1[78] Pro$", metro)
    attempt("phone-open-alpha", lambda: tap(r"^Alpha thread"))
    shot("phone-alpha")
    attempt("phone-open-tab-bravo", lambda: open_tab("Bravo"))
    shot("phone-two-chats")

    def switch() -> None:
        tap(r"^Open chats$", "right")
        shot("phone-open-chats")
        tap(r"^Alpha thread", "right")
        shot("phone-switched")

    def close() -> None:
        tap(r"^Open chats$", "right")
        tap(r"^Close this chat$")
        shot("phone-closed")

    def reopen() -> None:
        chat_menu()
        shot("phone-menu-with-reopen")
        tap(r"^Reopen closed chat$")
        shot("phone-reopened")

    attempt("phone-switch", switch)
    attempt("phone-close", close)
    attempt("phone-reopen", reopen)
    sh("xcrun", "simctl", "shutdown", udid)


def main() -> None:
    OUT.mkdir(exist_ok=True)
    start_backend()
    metro = metro_url()
    attempt("ipad", lambda: ipad(metro))
    attempt("iphone", lambda: iphone(metro))


try:
    main()
finally:
    log = TMP / "metro.log"
    if log.exists():
        kept = [line for line in log.read_text(errors="replace").splitlines() if not re.search(r"(?i)token|pair", line)]
        (OUT / "metro.log").write_text("\n".join(kept[-400:]))
