# Software factory

A service that watches the issues of other repos. When an issue gets a label, an agent implements it in a sandbox on one of our machines, and the factory opens a PR in that repo. The watched repos need the labels and nothing else.

| Issue label             | Taken by                         |
| ----------------------- | -------------------------------- |
| `agent:implement`       | whichever machine gets it first  |
| `agent:implement:mac`   | a Mac, under `seatbelt()`        |
| `agent:implement:linux` | a Linux machine, under `bwrap()` |

The factory sets `agent:in-progress` while it works, and `agent:blocked` with a comment when it gives up. Add a start label again to retry.

## Set up a machine

Do this on each machine, from a clone of this repo.

1. Install Node 22 or later, `git`, [`gh`](https://cli.github.com) and Claude Code, plus the tools the watched repos build with. Linux also needs [Bubblewrap](../../docs/guide/guide-bwrap.md#2-install-bubblewrap).
2. Run `npm ci` here, and log in with `gh auth login`.
3. Create `~/.sandcastle-factory/config.json`. Each machine needs its own `machine` name, and must keep it.

   ```json
   {
     "machine": "mac",
     "repos": [
       { "repo": "owner/shop", "setup": "npm ci", "check": "npm test" }
     ]
   }
   ```

4. Create `~/.sandcastle-factory/.env` with the token `claude setup-token` prints, and run `chmod 600` on it:

   ```text
   CLAUDE_CODE_OAUTH_TOKEN=...
   ```

5. Check the setup, create the labels, and start it:

   ```sh
   npm run factory -- check
   npm run factory -- labels
   npm run factory
   ```

### Config

| Key                   | Meaning                                                                        |
| --------------------- | ------------------------------------------------------------------------------ |
| `machine`             | This machine's name in claims.                                                 |
| `model`               | The Claude model. Default `claude-opus-5-6`.                                   |
| `pollSeconds`         | The pause between two looks at GitHub. Default 60.                             |
| `jobTimeoutMinutes`   | The longest the agent and the check may take together. Default 60.             |
| `repos[].repo`        | `owner/name`.                                                                  |
| `repos[].setup`       | Runs in the sandbox before the agent, such as `npm ci`.                        |
| `repos[].check`       | Runs in the sandbox after the agent. If it fails, the agent gets one more try. |
| `repos[].baseBranch`  | Where PRs go. Default: the repo's default branch.                              |
| `repos[].allowPublic` | Needed for a public repo, where strangers can write what the agent reads.      |

## Run it as a service

`service` prints the service file for this machine, with your shell's `PATH` in it. Print it again when that changes.

On a Mac (it runs while you are logged in, and logs to `~/.sandcastle-factory/factory.log`):

```sh
npm run -s factory:cli -- service > ~/Library/LaunchAgents/sandcastle.factory.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/sandcastle.factory.plist
```

On Linux (`enable-linger` keeps it running while you are logged out):

```sh
mkdir -p ~/.config/systemd/user
npm run -s factory:cli -- service > ~/.config/systemd/user/sandcastle-factory.service
systemctl --user enable --now sandcastle-factory
sudo loginctl enable-linger "$USER"
journalctl --user -u sandcastle-factory -f
```

## How the machines stay apart

A machine claims an issue by creating the branch `agent/issue-<number>` on GitHub, which works only once. The branch's first commit names the machine. The push at the end replaces that commit, and only if it is still there.

A machine that died in the middle of a job takes its own claim up again when it is back, up to three times. If a machine is gone for good, delete the branch and add the label again.

Each machine works on one issue at a time. Two PRs that touch the same files can still conflict.

## What the agent can do

- It works in a fresh clone, and can write only there. It can't read your home directory, your GitHub login or this config.
- It has the Claude token and an open network, `localhost` included. Watch only repos whose issue writers you trust.
- `setup` and `check` run in the sandbox too, without the Claude token.
- The factory pushes with git hooks off, and never pushes a change to `.github/`.
