# Server configuration — copy config.template.json to config.json and edit
import json, os
from pathlib import Path

CONFIG_DIR = Path.home() / ".config" / "venice-runner"
CONFIG_DIR.mkdir(parents=True, exist_ok=True)
CONFIG_FILE = CONFIG_DIR / "config.json"

DEFAULT_CONFIG = {
    "project_dir": str(Path.home() / "Public" / "sandbox"),
    "model": "lfm2.5-24b-a2b-turbo-brilliance-50x-neo-max-imatrix",
    "base_url": "http://127.0.0.1:1234/v1",
    "port": 8766,
    "snippets_dir": str(Path.home() / ".cache" / "venice-snippets"),
}


def load():
    if CONFIG_FILE.exists():
        cfg = json.loads(CONFIG_FILE.read_text())
    else:
        cfg = dict(DEFAULT_CONFIG)
        CONFIG_FILE.write_text(json.dumps(cfg, indent=2))
    return cfg