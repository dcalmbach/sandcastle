---
"@ai-hero/sandcastle": patch
---

A here-document in zsh, the shell agents run commands with on macOS, now works in `seatbelt()`. zsh ignores `TMPDIR` and writes each here-document to a file in `/tmp`, which the sandbox denies, so the command failed with "can't create temp file for here document: operation not permitted". `seatbelt()` now sets `TMPPREFIX` to a path in the sandbox's private temp directory. A `TMPPREFIX` you set through `env` still wins.
