"""Install/remove only the pet's hooks, keeping unrelated hooks and MCP config intact."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shlex
import sys
import tempfile

home = Path.home()
base = home / ".local/share/asumi-desktop-pet"
source = Path(__file__).with_name("pet-work-event.py").read_bytes()
relay = base / ("work-" + hashlib.sha256(source).hexdigest()[:16] + ".py")
name = "asumi-pet"
events = {
    "codex": {"UserPromptSubmit": "think", "PreToolUse": "tool", "PermissionRequest": "approval",
              "PostToolUse": "after", "Stop": "stop", "Interrupt": "interrupt"},
    "agy": {"PreInvocation": "think", "PreToolUse": "tool", "PostToolUse": "after", "Stop": "stop"},
}
paths = {"codex": Path(os.environ.get("CODEX_HOME") or home / ".codex") / "hooks.json",
         "agy": home / ".gemini/config/hooks.json"}


def write(path, data):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        f.write(data)
    os.replace(f.name, path)


def owned(group):
    hooks = group.get("hooks", [])
    if len(hooks) != 1:
        return False
    cmd = shlex.split(hooks[0].get("command", ""))
    return (len(cmd) == 6 and cmd[1:3] == ["-I", "-S"] and Path(cmd[3]).parent == base
            and Path(cmd[3]).match("work-*.py") and cmd[4] == "codex")


def update(client, remove):
    path = paths[client]
    if path.is_symlink():
        raise ValueError(f"拒绝覆盖符号链接 {path}")
    previous = path.read_bytes() if path.exists() else b""
    data = json.loads(previous or b"{}")
    if client == "codex":
        group = data.setdefault("hooks", {})
        for event in events[client]:
            if event in group:
                group[event] = [item for item in group[event] if not owned(item)]
                if not group[event]:
                    del group[event]
    else:
        if name in data:
            commands = data[name].get("PreInvocation", [])
            if len(commands) != 1 or str(base / "work-") not in commands[0].get("command", ""):
                raise ValueError("AGY 已存在同名配置，请检查后重试")
        data.pop(name, None)
        group = {}
        if not remove:
            data[name] = group

    if not remove:
        for event, code in events[client].items():
            command = shlex.join([sys.executable, "-I", "-S", str(relay), client, code])
            handler = {"type": "command", "command": command, "timeout": 2}
            if client == "codex" or event in ("PreToolUse", "PostToolUse"):
                handler = {"hooks": [handler]}
            group.setdefault(event, []).append(handler)
    if client == "codex" and not group:
        data.pop("hooks", None)
    if not previous and remove:
        return
    if previous and data == json.loads(previous):
        return
    if path.exists() and path.read_bytes() != previous:
        raise ValueError("配置已变化，请重新运行")
    write(path, (json.dumps(data, ensure_ascii=False, indent=2) + "\n").encode())


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("client", choices=["codex", "agy", "both"])
    parser.add_argument("--remove", action="store_true")
    args = parser.parse_args()
    if not args.remove and (not relay.exists() or relay.read_bytes() != source):
        write(relay, source)
    for client in (events if args.client == "both" else [args.client]):
        update(client, args.remove)
        print(client, "已移除桌宠事件" if args.remove else "已登记桌宠事件")
