"""One-way local event relay. Leave permissions to the host. Never read transcripts or log."""
import os
import sys


def main():
    if os.environ.get("ASUMI_PET_CHAT") or len(sys.argv) != 3:
        return
    source, event = sys.argv[1:]
    runtime = os.environ.get("XDG_RUNTIME_DIR") or f"/run/user/{os.getuid()}"
    if not os.path.isdir(runtime):
        runtime = os.path.expanduser("~/.cache")
    with open(os.path.join(runtime, "asumi-desktop-pet", "session.json"), "rb") as file:
        session_data = file.read(1024)

    import hashlib
    import json
    import socket

    session = json.loads(session_data)
    # The host supplies JSON on stdin. Only classify metadata, never forward it.
    limit = 4 * 1024 * 1024
    raw = sys.stdin.buffer.read(limit + 1)
    if len(raw) > limit:
        return
    data = json.loads(raw or b"{}")
    call = data.get("toolCall") or {}
    tool = str(call.get("name") or data.get("tool_name") or data.get("toolName") or "").lower()
    if "asumi_pet" in tool or "asumi-pet" in tool:
        return
    args = call.get("args") or data.get("toolInput") or {}
    if tool == "call_mcp_tool" and args.get("ServerName") == "asumi-pet":
        return
    if source == "agy" and event == "stop":
        reason = data.get("terminationReason")
        if reason == "USER_CANCELED":
            event = "interrupt"
        elif reason in ("ERROR", "MAX_INVOCATIONS", "MAX_FORCED_INVOCATIONS", "MAX_TOKEN_BUDGET_EXCEEDED"):
            event = "error"
        elif data.get("fullyIdle") is False:
            event = "background"

    # Rotate the opaque identifier whenever the user switches work linkage on.
    task = data.get("turn_id") or data.get("conversationId") or data.get("session_id") or source
    key = hashlib.blake2b(str(task).encode(), key=bytes.fromhex(session["token"]), digest_size=8).hexdigest()
    payload = {"id": 1, "token": session["token"], "name": "work_event",
               "args": {"source": source, "event": event, "key": key}}
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as conn:
        conn.settimeout(0.25)
        conn.connect(("127.0.0.1", int(session["port"])))
        conn.sendall(json.dumps(payload).encode() + b"\n")
        conn.recv(256)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        # Missing session, unsupported input or unavailable pet must not block work.
        pass
    finally:
        # PreToolUse requires a decision even when offline or ignored.
        # "allow" passes control to the next hook or AGY's default policy.
        if sys.argv[1:] == ["agy", "tool"]:
            print('{"decision":"allow"}')
        elif sys.argv[1:2] == ["agy"]:
            print("{}")
