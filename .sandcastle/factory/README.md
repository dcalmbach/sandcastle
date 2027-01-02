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
2. Run the installer:

   ```sh
   .sandcastle/factory/install.sh
   ```

It asks for the repos to watch and a Claude token, checks the setup, creates the labels, and offers to run the factory as a service. Run it again after a change to the config, a new Node, or a `git pull`: it keeps your answers and offers a restart. `install.sh remove` takes the service away and keeps the rest.

Everything it writes is in `~/.sandcastle-factory`: `config.json`, the token in `.env`, the logs and the checkouts.

Without the service, start the factory in a terminal with `npm run factory`.

### Config

`~/.sandcastle-factory/config.json`, for example:

```json
{
  "machine": "mac",
  "repos": [{ "repo": "owner/shop", "setup": "npm ci", "check": "npm test" }]
}
```

| Key                   | Meaning                                                                        |
| --------------------- | ------------------------------------------------------------------------------ |
| `machine`             | This machine's name in claims.                                                 |
| `model`               | The Claude model. Default `claude-opus-5-6`.                                   |
| `pollSeconds`         | The pause between two looks at GitHub. Default 60.                             |
| `jobTimeoutMinutes`   | The longest the agent and the check may take together. Default 60.             |
| `repos[].repo`        | `owner/name`.                                                                  |
| `repos[].setup`       | Runs in the sandbox before the agent, such as `npm ci`.                        |
| `repos[].check`       | Runs in the sandbox after the agent. If it fails, the agent gets one more try. |
| `repos[].swift`       | `true` for a Swift package: see [Swift packages](#swift-packages).             |
| `repos[].baseBranch`  | Where PRs go. Default: the repo's default branch.                              |
| `repos[].allowPublic` | Needed for a public repo, where strangers can write what the agent reads.      |

### Swift packages

Swift's tools write to your user temp and cache directories, which the Mac sandbox denies. With `"swift": true`, each job gets a directory of its own in both, and nothing else in them is opened. Your check needs two flags:

```json
{
  "repo": "owner/app",
  "swift": true,
  "check": "swift test --disable-sandbox --build-system native"
}
```

`--disable-sandbox` turns off SwiftPM's own sandbox, which can't start inside ours. `--build-system native` picks SwiftPM's older build system, because the default one can't link there. SwiftPM has deprecated it, so a later Xcode may break this. `xcodebuild` doesn't work in the sandbox. On Linux the setting does nothing.

macOS may keep the factory from deleting a job's temp directory, `sandcastle-swift-…`. It is harmless, and macOS clears it itself.

## See what it does

```sh
.sandcastle/factory/monitor.sh          # the factory, its issues and its PRs
.sandcastle/factory/monitor.sh watch    # the same, again every 30 seconds
.sandcastle/factory/monitor.sh agent    # follow the agent at work
.sandcastle/factory/monitor.sh log      # follow the factory's own log
```

The issues and PRs are those of every machine; the logs are this machine's. A PR's text holds the agent's own report. When a job fails, its issue gets `agent:blocked` and a comment with the reason.

## The service

On a Mac it is the launchd agent `sandcastle.factory`, and runs while you are logged in. On Linux it is the systemd user service `sandcastle-factory`; the installer turns on lingering, so that it also runs while you are logged out. Both restart the factory when it stops, and carry the `PATH` of the shell that installed them.

## How the machines stay apart

A machine claims an issue by creating the branch `agent/issue-<number>` on GitHub, which works only once. The branch's first commit names the machine. The push at the end replaces that commit, and only if it is still there.

A machine that died in the middle of a job takes its own claim up again when it is back, up to three times. If a machine is gone for good, delete the branch and add the label again.

Each machine works on one issue at a time. Two PRs that touch the same files can still conflict.

## What the agent can do

- It works in a fresh clone, and can write only there. It can't read your home directory, your GitHub login or this config.
- It has the Claude token and an open network, `localhost` included. Watch only repos whose issue writers you trust.
- `setup` and `check` run in the sandbox too, without the Claude token.
- Its commits carry your GitHub name and noreply address, not the ones in your git config.
- The factory pushes with git hooks off, and never pushes a change to `.github/`.
