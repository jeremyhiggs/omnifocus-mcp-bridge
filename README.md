# OmniFocus MCP bridge

Run OmniFocus MCP tools over authenticated HTTP on your Mac. The bridge starts
the pinned [`omnifocus-mcp-enhanced`](https://github.com/jqlts1/omnifocus-mcp-enhanced)
server locally over stdio and exposes it at `http://127.0.0.1:3050/mcp`.
It requires a bearer token and exposes read-only tools by default. Tailscale
Serve is optional; the LaunchAgent stays local unless you enable it.

## First-time setup

You need macOS with OmniFocus installed. The packaged release runs on Apple
Silicon and needs no system Node.js or pnpm. To build from a checkout, install
mise. The commands below install the locked Node.js and pnpm versions. Tailscale
is needed only if you enable Serve.

```sh
mise install --locked node pnpm
mise run setup
mise run token:generate
mise run release
```

Run `mise run token:generate` only if this is a new installation. It creates a
token in `${XDG_CONFIG_HOME:-$HOME/.config}/omnifocus-mcp-bridge/token` without
printing it. If that file already exists, keep it so existing clients retain
their credentials. The config directory has mode `0700`; the token file has
mode `0600`.

To make the LaunchAgent available through your tailnet, install and connect
Tailscale, then create or edit
`${XDG_CONFIG_HOME:-$HOME/.config}/omnifocus-mcp-bridge/config.env` **before**
installing the agent:

```dotenv
OMNIFOCUS_MCP_TAILSCALE_SERVE=true
```

Keep `config.env` at mode `0600` and its directory at `0700`. You do not need
`config.env` for a local-only installation. The installer requires the
`tailscale` command only when Serve is enabled.

Install and start the background service:

```sh
mise run launchd:install
```

The installer copies the standalone release into
`~/Library/Application Support/omnifocus-mcp-bridge/releases/` and starts the
LaunchAgent directly from that copy. It validates the replacement executable,
plist, and private configuration before asking launchd to unload the current
agent. It waits for removal before replacing the installed plist. If the
wait times out or launchd cannot confirm removal, the installer keeps the
existing files and release and removes the staged release and any config file
migrated during the attempt.

After startup, the installer reports its progress in the terminal and waits
for an authenticated `count_tasks` call through the new LaunchAgent. The check
loads the token from the same private configuration as the service. It prints
neither the token nor OmniFocus data. If macOS prompts for Automation access,
allow access to OmniFocus. The installer gives the read up to 60 seconds and
removes previous releases only after it succeeds. On failure it returns a
nonzero exit code, reports the failed step, and keeps the previous releases.
For error `-1743`, review System Settings > Privacy & Security > Automation.
Then run `mise run test:live` or retry the installer.
[Apple’s Automation settings guide](https://support.apple.com/en-au/guide/mac-help/mchl07817563/mac)

## Connect a client

For a client on the Mac, use:

```text
http://127.0.0.1:3050/mcp
```

When Serve is enabled, run `tailscale serve status` and use the shown tailnet
hostname with `/omnifocus-mcp`:

```text
https://<mac-name>.<tailnet>.ts.net/omnifocus-mcp
```

Both endpoints require the same header:

```text
Authorization: Bearer <contents of ~/.config/omnifocus-mcp-bridge/token>
```

If you use `XDG_CONFIG_HOME`, read the token from that directory instead. An
unauthenticated request to either endpoint should return HTTP `401`; this is
a quick way to confirm the route reaches the bridge without exposing a token:

```sh
curl -i http://127.0.0.1:3050/mcp
```

The local endpoint works whether Serve is enabled or not. Read-only mode is on
by default. Set `OMNIFOCUS_MCP_READ_ONLY=false` in private `config.env` only
if clients should be able to change OmniFocus data.

## Foreground runs

Stop the LaunchAgent first if it already uses port 3050. Then run one of:

```sh
mise run start           # local only, regardless of config.env
mise run start:tailscale  # register Serve, regardless of config.env
```

Both commands build before starting. Serve uses the fixed `/omnifocus-mcp`
path and requires a nonzero local port. It accepts an existing route to this
bridge, refuses to overwrite a different target, and leaves unrelated Serve
routes alone.

Disabling `OMNIFOCUS_MCP_TAILSCALE_SERVE` stops registration on future agent
starts. A background Serve route already registered with `--bg` persists until
you remove it. To remove **only** this path, then check the remaining routes:

```sh
tailscale serve --https=443 --set-path=/omnifocus-mcp off
tailscale serve status
```

Do not use `tailscale serve reset` when other routes are configured. See
[Tailscale's Serve CLI reference](https://tailscale.com/docs/reference/tailscale-cli/serve#disable-tailscale-serve).

## Configuration and security

The user config file is `$XDG_CONFIG_HOME/omnifocus-mcp-bridge/config.env`,
defaulting to `~/.config/omnifocus-mcp-bridge/config.env`. A direct run loads
that file first, then a local `.env`, then process environment values; later
values win. The installed LaunchAgent has no `.env` and reads from its own
working directory, so a checkout `.env` does not affect it. The installer
records `XDG_CONFIG_HOME` in the LaunchAgent for custom config locations.

| Setting | Default | Purpose |
| --- | --- | --- |
| `OMNIFOCUS_MCP_HOST` | `127.0.0.1` | HTTP bind address. Serve requires `127.0.0.1` or `localhost`. |
| `OMNIFOCUS_MCP_PORT` | `3050` | Local HTTP port. Serve requires a fixed, nonzero port. |
| `OMNIFOCUS_MCP_READ_ONLY` | `true` | Set to `false` to expose mutating tools. |
| `OMNIFOCUS_MCP_TAILSCALE_SERVE` | `false` | Register `/omnifocus-mcp` on LaunchAgent startup. |
| `OMNIFOCUS_MCP_VERBOSE` | `false` | Enable redacted request logs. |
| `OMNIFOCUS_MCP_TOKEN_FILE` | User-config `token` file | Override the private bearer-token file. |
| `OMNIFOCUS_MCP_TOKEN` | unset | Direct token override; avoid typing tokens into shell history. |
| `OMNIFOCUS_MCP_ENV_FILE` | local `.env` when present | Select another direct-run dotenv file; an explicit path must exist. |
| `OMNIFOCUS_MCP_UPSTREAM_COMMAND` | Node.js | Override the stdio upstream command for testing. |
| `OMNIFOCUS_MCP_UPSTREAM_ARGS` | Bundled upstream entry point | Override arguments using a JSON array or shell-like quoted string. |

The config directory must be owned by the current user with mode `0700`.
`config.env` and token files must be regular, user-owned files with mode
`0600`; symlinks are rejected. Relative token paths in `config.env` resolve
beside that file, while paths in a local `.env` resolve beside the local file.
The bridge refuses to start without a token. Tailscale access does not replace
bearer authentication.

To create an optional config file with the required permissions:

```sh
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/omnifocus-mcp-bridge"
mkdir -p -m 700 "$CONFIG_DIR"
touch "$CONFIG_DIR/config.env"
chmod 700 "$CONFIG_DIR"
chmod 600 "$CONFIG_DIR/config.env"
```

The upstream server stays local to the Mac. The bridge imports no upstream
internals. Binding plain HTTP to a LAN address is possible with
`OMNIFOCUS_MCP_HOST=0.0.0.0`, but it is not HTTPS; prefer loopback with
Tailscale Serve for remote access.

In read-only mode, the exposed tools are `dump_database`, `get_task_by_id`,
`read_task_attachment`, `get_tasks`, `filter_tasks`, `get_projects`,
`manage_perspectives` (`list` and `get` only), and `count_tasks`. Known and
unknown mutating tools are blocked. Custom-perspective task reads use
`get_tasks` with `source: "custom"`; task IDs are returned in structured
output.

## Releases and updates

GitHub releases are source-only. Each release records the tested commit with
an immutable tag. Building locally avoids distributing a macOS binary that
would need Developer ID signing and notarization to pass Gatekeeper.

On your Apple Silicon Mac, check out the release tag or extract its GitHub
source archive. Follow the dependency steps in [First-time setup](#first-time-setup)
and run `mise run release` from the source directory.

The build writes `release/omnifocus-mcp-bridge/` and
`release/omnifocus-mcp-bridge.tar.gz` for Apple Silicon. Its single executable
contains the bridge, upstream server, OmniFocus scripts, and a pinned Node.js
runtime. Mise verifies the Node.js installation using `mise.lock`. The build
embeds that same Node.js executable and ad hoc signs the result for macOS. The
archive also contains install scripts and license notices. It excludes
`.env`, token files, `.secrets`, and `node_modules`. A local `.env` placed in
the release folder survives rebuilds for direct runs, but is never copied into
an installed release.

After building a new release, run `mise run launchd:install` again to
update and verify the background service. Compare these versions to see whether
the installed agent needs updating:

```sh
release/omnifocus-mcp-bridge/omnifocus-mcp-bridge --version
mise run launchd:logs
```

The version combines `package.json`'s version with a short hash of the
bundled release contents. The running version appears in the startup log and MCP
`serverInfo.version`.

Run an extracted archive from its folder:

```sh
./scripts/generate-token.sh # only if no token exists yet
./scripts/run-server.sh
# Or: ./scripts/run-tailscale.sh
```

Install an extracted archive with `./scripts/install-launch-agent.sh`, or
pass its folder to the checkout's installer. From the extracted release, run
`./scripts/check-bridge.sh` to verify app access. On migration, if `config.env`
does not exist, the installer copies a previous release's `.env` (or the
source release's `.env`) into the private user config directory. It rejects
inline tokens and release-local token paths; move those tokens to a separate
private file before installing. Existing `config.env` is left untouched.

The LaunchAgent plist is
`~/Library/LaunchAgents/local.omnifocus-mcp-bridge.plist`. The installed release
lives outside `~/Documents` to avoid macOS background-item privacy restrictions.
Launchd runs the release's `omnifocus-mcp-bridge` executable directly. Homebrew
and mise updates cannot change the runtime inside it. A bridge update may
prompt for Automation consent during the installer check.

### Publishing a release

Increase the stable version in `package.json` and add a matching `## VERSION`
section to [CHANGELOG.md](CHANGELOG.md). A push to `main` that increases the
version publishes a release after all CI checks pass. CI tags the tested commit
as `vVERSION` and uses the changelog entry as its release notes.

Enable release immutability under **Settings → General → Releases**. The workflow
checks that GitHub marked the published release immutable. Rerun the version-bump
workflow after a transient failure. If the fix needs a different commit after
the tag exists, use a new version and changelog entry.

## Troubleshooting

Read the agent logs or uninstall it with:

```sh
mise run launchd:logs
mise run launchd:uninstall
```

To enable redacted request logs, set `OMNIFOCUS_MCP_VERBOSE=true` in the
private config file and reinstall, or add `--verbose` to a foreground run.
Logs include request metadata and authorization success, but never tokens or
request bodies. A logged `401` means the request reached the bridge without
a valid token. A `502` with no bridge request log suggests the request did not
reach the bridge. Check the Serve route and local listener:

```sh
tailscale serve status --json
lsof -nP -iTCP:3050 -sTCP:LISTEN
```

## Restarting and testing the bridge

From this checkout, restart the installed service and test it:

```sh
mise run launchd:restart
mise run test:live
```

The restart command restores the log directory and restarts only `local.omnifocus-mcp-bridge`.
It uses the existing LaunchAgent and installed release. It does not rebuild or install the checkout.
After restart, the command waits up to ten seconds for launchd to report `running`.
Run `mise run test:live` to check actual app access.

The restart command uses:

```sh
launchctl kickstart -k "gui/$(id -u)/local.omnifocus-mcp-bridge"
```

The live test checks unauthenticated HTTP `401`, authenticated MCP initialization, tool discovery, and a read-only OmniFocus call.
It reports the running bridge version and exits with a nonzero status on error.
Network checks share a 20-second timeout.
It does not print the bearer token or app content. It does not create or edit app data.
A `401` check alone does not prove that the bridge can control OmniFocus.

The test uses the normal configuration precedence, including checkout `.env` overrides.
Use the same `XDG_CONFIG_HOME`, host, port, and token configuration as the running service.
An optional URL tests the Tailscale route with the same token:

```sh
mise run test:live https://<mac-name>.<tailnet>.ts.net/omnifocus-mcp
```

Only use an endpoint you trust. The command sends your bridge token to that endpoint over HTTPS.
Plain HTTP is accepted only for loopback addresses. Redirects are rejected.
Run the test on the Mac that holds the private bridge configuration.

The extracted release includes standalone scripts for these operations:

```sh
./scripts/restart-launch-agent.sh
./scripts/check-bridge.sh
```

## Development

Use `mise run` for project commands and `mise tasks` to list them. The `setup`,
`audit`, and `outdated` tasks call pnpm. Development and build tasks use the
tools installed in `node_modules`.

```sh
mise run setup
mise run validate
mise run build
```

`validate` runs `format:check`, `lint`, `typecheck`, and `test`. Run `audit` and
`test:live` separately for the dependency audit and the authenticated app read.
When updating pnpm, set the same exact version in `mise.toml` and `package.json`
and refresh `mise.lock`.

The source checkout resolves the pinned upstream package's `bin` entry and
starts it as a child stdio MCP process. A release starts the same executable
with its `upstream` subcommand to run the embedded stdio server. To test another
stdio server:

```sh
OMNIFOCUS_MCP_UPSTREAM_COMMAND=node \
OMNIFOCUS_MCP_UPSTREAM_ARGS='["/absolute/path/to/custom/server.js"]' \
mise run start
```

Tests use a fake stdio MCP process. The release test starts the bundled real
upstream with a mock `osascript` and checks relocation and installation with
a temporary home and mock `launchctl` and Tailscale commands.

To check dependency updates and vulnerabilities:

```sh
mise run outdated
mise run audit
```

CI runs formatting, lint, typecheck, tests, and release builds on pull
requests. Dependency audits run on pull requests, pushes to `main`, and daily
at 00:00 UTC. Moderate-or-higher findings fail the audit; registry errors
are not ignored. Scheduled workflows start from the default branch.
