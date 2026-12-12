#!/usr/bin/env python3
"""Tiny local server that saves/runs code snippets from Venice chat."""
from __future__ import annotations

import json
import os

import subprocess
import sys
import tempfile
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

SNIPPET_DIR = Path.home() / ".cache" / "venice-snippets"
SNIPPET_DIR.mkdir(parents=True, exist_ok=True)
LATEST_SYMLINK = SNIPPET_DIR / "latest"
CONFIG_DIR = Path.home() / ".config" / "venice-runner"
CONFIG_DIR.mkdir(parents=True, exist_ok=True)
PROJECTS_FILE = CONFIG_DIR / "projects.json"
MAX_BODY = 100_000
TIMEOUT_S = 60


def load_projects():
    if PROJECTS_FILE.exists():
        return json.loads(PROJECTS_FILE.read_text())
    return {"current": "", "projects": []}


def save_projects(data):
    PROJECTS_FILE.write_text(json.dumps(data, indent=2))


class Handler(BaseHTTPRequestHandler):
    server_version = "VeniceRunner/1.0"

    def log_message(self, fmt, *args):
        sys.stderr.write(f"[venice-runner] {fmt % args}\n")

    def send_json(self, status, body):
        raw = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "POST, GET, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()
        self.wfile.write(raw)

    def do_OPTIONS(self):
        self.send_json(204, {})

    def do_GET(self):
        if self.path == "/health":
            return self.send_json(200, {"ok": True})
        if self.path == "/latest":
            try:
                path = os.readlink(str(LATEST_SYMLINK))
                content = Path(path).read_text()
                return self.send_json(200, {"path": path, "content": content})
            except (OSError, FileNotFoundError):
                return self.send_json(404, {"error": "no snippet saved yet"})
        if self.path == "/project":
            proj = load_projects()
            return self.send_json(200, proj)
        self.send_json(404, {"error": "not found"})

    def do_POST(self):
        if self.path not in ("/", "/venice", "/run", "/save", "/project"):
            return self.send_json(404, {"error": "not found"})
        if self.client_address[0] not in ("127.0.0.1", "::1"):
            return self.send_json(403, {"error": "loopback only"})
        try:
            length = int(self.headers.get("Content-Length", 0))
        except ValueError:
            length = 0
        if length <= 0 or length > MAX_BODY:
            return self.send_json(413, {"error": "body too large"})
        try:
            body = json.loads(self.rfile.read(length))
        except (json.JSONDecodeError, OSError):
            return self.send_json(400, {"error": "invalid json"})

        code = body.get("code", "").strip()
        lang = body.get("lang", "sh")
        action = body.get("action", "save")
        cwd = body.get("cwd", "").strip()

        # Project management actions don't need code
        if action == "set-project":
            proj = load_projects()
            path = body.get("path", "").strip()
            if path:
                resolved = str(Path(path).expanduser().resolve())
                proj["current"] = resolved
                existing = [p for p in proj["projects"] if p["path"] == resolved]
                if not existing:
                    name = body.get("name", Path(resolved).name)
                    proj["projects"].append({"name": name, "path": resolved})
                save_projects(proj)
            return self.send_json(200, proj)

        if action == "list-projects":
            return self.send_json(200, load_projects())

        if not code:
            return self.send_json(400, {"error": "empty code"})

        # Detect shebang or language for extension
        ext = {"py": ".py", "js": ".js", "sh": ".sh", "bash": ".sh", "python": ".py",
               "javascript": ".js", "typescript": ".ts", "go": ".go", "rust": ".rs",
               "c": ".c", "cpp": ".cpp", "ruby": ".rb", "perl": ".pl", "lua": ".lua"}.get(lang, ".txt")
        if code.startswith("#!"):
            ext = ".sh"

        ts = int(time.time() * 1000)
        fname = f"snippet-{ts}{ext}"
        fpath = SNIPPET_DIR / fname
        fpath.write_text(code)

        # Update latest symlink atomically
        tmp = SNIPPET_DIR / f".{fname}.tmp"
        tmp.symlink_to(fpath)
        tmp.rename(LATEST_SYMLINK)

        if action == "save":
            return self.send_json(200, {"action": "saved", "path": str(fpath), "note": f"Run: ./{fname}  (or: /home/zoat/.local/bin/run-snippet)"})

        if action == "run":
            try:
                fpath.chmod(fpath.stat().st_mode | 0o111)

                # Auto-detect project from cd commands in code
                auto_project = ""
                for line in code.splitlines():
                    stripped = line.strip()
                    if stripped.startswith("cd ") and not stripped.startswith("cd /") and "~" not in stripped:
                        # relative cd — resolve against current dir or home
                        parts = stripped.split(None, 2)
                        if len(parts) >= 2:
                            auto_project = os.path.expanduser(parts[1])
                    elif stripped.startswith("cd ~"):
                        parts = stripped.split(None, 2)
                        if len(parts) >= 2:
                            auto_project = os.path.expanduser(parts[1])
                    elif stripped.startswith("cd /"):
                        parts = stripped.split(None, 2)
                        if len(parts) >= 2:
                            auto_project = parts[1]

                # Use explicit cwd, then auto-detected, then saved project, then fallback
                run_dir = str(Path(cwd).resolve()) if cwd else ""
                if not run_dir:
                    run_dir = auto_project if auto_project else load_projects().get("current", "") or str(SNIPPET_DIR)

                # If we auto-detected a project, save it
                if auto_project and os.path.isdir(auto_project):
                    proj = load_projects()
                    resolved = str(Path(auto_project).resolve())
                    if resolved != proj.get("current"):
                        proj["current"] = resolved
                        existing = [p for p in proj["projects"] if p["path"] == resolved]
                        if not existing:
                            proj["projects"].append({"name": Path(resolved).name, "path": resolved})
                        save_projects(proj)

                cmd = ["bash", str(fpath)] if ext in (".sh", ".txt") else [str(fpath)]
                result = subprocess.run(
                    cmd, capture_output=True, text=True, timeout=TIMEOUT_S, cwd=run_dir
                )
                return self.send_json(200, {
                    "action": "run", "exit_code": result.returncode,
                    "stdout": result.stdout[-10000:], "stderr": result.stderr[-5000:],
                    "project": run_dir
                })
            except subprocess.TimeoutExpired:
                return self.send_json(408, {"error": "timed out"})
            except OSError as e:
                return self.send_json(400, {"error": str(e)})

        self.send_json(400, {"error": f"unknown action: {action}"})


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8766
    httpd = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    print(f"venice-runner listening on 127.0.0.1:{port}", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()