# Venice Code Runner

Execute code blocks from Venice.ai chat directly — run, save, copy, and auto-loop with AI responses.

## Features

- **▶ Run** — execute code blocks on your local machine
- **💾 Save** — save snippets to `~/.cache/venice-snippets/`
- **📋 Copy** — copy code to clipboard
- **Batch queue** — check multiple blocks, run all at once
- **⟳ Auto-run** — fully autonomous loop: detect → run → send results → wait for AI → repeat
- **Send to chat** — output pasted back into Venice and sent automatically

## Quick start

### 1. Local server

```bash
cp server/venice-runner.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now venice-runner.service
```

### 2. Userscript

Install [Violentmonkey](https://addons.mozilla.org/en-US/firefox/addon/violentmonkey/) (Firefox) or [Tampermonkey](https://www.tampermonkey.net/) (Chrome), then open:

```
extension/venice-code-runner.user.js
```

### 3. CLI helpers (optional)

```bash
cp server/vcr-cli.py ~/.local/bin/vcr
chmod +x ~/.local/bin/vcr
# Set project: vcr ~/my-project
```

## Usage

| Button | Action |
|--------|--------|
| ▶ | Run code block, show output popup |
| 💾 | Save to `~/.cache/venice-snippets/latest` |
| 📋 | Copy code |
| ☐ | Check for batch execution |
| ▶▶ Run N | Execute all checked blocks |
| ⟳ Auto | Toggle autonomous loop |

## How auto-run works

1. Toggle **⟳ Auto** ON
2. New code blocks from AI responses are auto-detected and checked
3. After 3s of no new blocks, they're executed
4. Results are pasted into Venice chat and sent
5. Script waits for AI to finish generating
6. Detects new blocks → repeat

## Requirements

- Python 3.10+
- LM Studio or any OpenAI-compatible local server on `127.0.0.1:1234`
- Firefox with Violentmonkey, or Chrome with Tampermonkey