# Changelog

## 0.2.1

- Fix project listings, task filtering, and forecast reads by backporting
  the upstream OmniFocus server's output schema correction.
- Resolve three `cross-spawn` dependency advisories with version 7.1.2.
- Add regression tests for the affected upstream MCP output schemas.

## 0.2.0

- The Apple Silicon release runs as one executable with Node.js 26.13.1,
  the bridge, and the OmniFocus server embedded. An installed bridge keeps
  its runtime across Homebrew and mise updates.
- The LaunchAgent installer logs progress and waits for an authenticated,
  read-only OmniFocus call using the existing private token. Approve any
  macOS Automation prompt during the check. If the check fails, the installer
  exits with an error and keeps the previous release.
- A version bump on `main` publishes an immutable GitHub release for the
  tested source commit after CI passes.
