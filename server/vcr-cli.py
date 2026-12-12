#!/usr/bin/env python3
"""CLI to set the active project for Venice Code Runner."""
import json, os, sys, urllib.request, urllib.error
from pathlib import Path

BASE = "http://127.0.0.1:8766"

def req(method, path, body=None):
    data = json.dumps(body).encode() if body else None
    r = urllib.request.Request(BASE + path, data=data, method=method,
                                headers={"Content-Type": "application/json"} if data else {})
    try:
        with urllib.request.urlopen(r, timeout=3) as resp:
            return resp.status, json.loads(resp.read())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read())
    except (urllib.error.URLError, ConnectionRefusedError):
        return 0, {"error": "server not running (systemctl --user start venice-runner)"}

def main():
    args = sys.argv[1:]

    if not args or args[0] in ("status", "current"):
        _, data = req("GET", "/project")
        if data.get("current"):
            print(data["current"])
        else:
            print("(no project set)")
        return

    if args[0] in ("list", "ls"):
        _, data = req("GET", "/project")
        projects = data.get("projects", [])
        if not projects:
            print("No registered projects.")
            return
        for p in projects:
            mark = "  ← current" if p["path"] == data.get("current") else ""
            print(f"  {p['name']:20s} {p['path']}{mark}")
        return

    if args[0] in ("set", "."):
        path = os.getcwd() if args[0] == "." else args[1] if len(args) > 1 else args[0]
        path = os.path.abspath(os.path.expanduser(path))
        name = Path(path).name
        status, data = req("POST", "/project", {"action": "set-project", "path": path, "name": name})
        if status == 200:
            print(f"Project set to: {path}")
        else:
            print(f"Error: {data.get('error', 'unknown')}", file=sys.stderr)
            sys.exit(1)
        return

    # Bare path shorthand
    path = os.path.abspath(os.path.expanduser(args[0]))
    if os.path.isdir(path):
        name = Path(path).name
        status, data = req("POST", "/project", {"action": "set-project", "path": path, "name": name})
        if status == 200:
            print(f"Project set to: {path}")
        else:
            print(f"Error: {data.get('error', 'unknown')}", file=sys.stderr)
            sys.exit(1)
        return

    print(f"Usage: vcr [status|list|set <path>|.]", file=sys.stderr)
    sys.exit(1)

if __name__ == "__main__":
    main()