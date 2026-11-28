import {
  execFile,
  execFileSync,
  spawn,
  type ChildProcessWithoutNullStreams,
} from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile, stat, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { expect, test } from "vitest";
import { promisify } from "node:util";

const root = fileURLToPath(new URL("../", import.meta.url));

test("relocated release runs without dependencies and installation cleans old releases", async () => {
  const temp = await mkdtemp(path.join(tmpdir(), "omnifocus-release-"));
  const release = path.join(temp, "release & portable");
  const bin = path.join(temp, "bin");
  const automationLog = path.join(temp, "automation.log");
  const launchLog = path.join(temp, "launch.log");
  const tailscaleLog = path.join(temp, "tailscale.log");
  const oldLauncher = path.join(temp, "old-launcher");
  const oldPlist = path.join(temp, "old-plist");
  let child: ChildProcessWithoutNullStreams | undefined;
  let client: Client | undefined;
  try {
    execFileSync(process.execPath, ["scripts/build-release.mjs", release], { cwd: root });
    const metadata = JSON.parse(await readFile(path.join(release, "package.json"), "utf8"));
    const version = `${metadata.version}+${metadata.buildId}`;
    expect(metadata.buildId).toMatch(/^[0-9a-f]{12}$/);
    const executable = path.join(release, "omnifocus-mcp-bridge");
    expect(execFileSync(executable, ["--version"], { cwd: temp }).toString().trim()).toBe(version);
    execFileSync("codesign", ["--verify", executable]);
    await mkdir(bin);
    expect(await readdir(release)).not.toContain("runtime");
    expect(await readdir(release)).not.toContain("dist");
    expect(await readdir(release)).not.toContain("upstream");
    expect(await readdir(release)).not.toContain("node_modules");
    expect(await readdir(release)).not.toContain(".secrets");
    expect(await readdir(release)).not.toContain(".env");
    const notices = await readFile(path.join(release, "THIRD_PARTY_NOTICES.txt"), "utf8");
    expect(notices).toContain("@modelcontextprotocol/sdk@");
    expect(notices).toContain("omnifocus-mcp-enhanced@2.2.0");
    expect(notices).not.toContain("undefined@");
    const env = {
      ...Object.fromEntries(
        Object.entries(process.env).filter(
          ([key]) =>
            !key.startsWith("OMNIFOCUS_MCP_") && key !== "NODE_PATH" && key !== "NODE_OPTIONS",
        ),
      ),
      PATH: `${bin}:/usr/bin:/bin`,
      HOME: path.join(temp, "home & settings"),
      XDG_CONFIG_HOME: path.join(temp, "home & settings", "xdg & config"),
      OMNIFOCUS_MCP_PORT: "0",
    };
    // Fail if any release command attempts to rebuild or install dependencies.
    await writeFile(path.join(bin, "pnpm"), "#!/bin/sh\nexit 97\n", { mode: 0o755 });
    await writeFile(path.join(bin, "sleep"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    await writeFile(
      path.join(bin, "launchctl"),
      `#!/bin/sh
state='${path.join(temp, "launch.state")}'
pidfile="$state.pid"
log='${launchLog}'
plist="$HOME/Library/LaunchAgents/local.omnifocus-mcp-bridge.plist"
exec 3>>"$log"
echo "$*" >&3

record_installed_files() {
  if [ -f '${oldPlist}' ]; then
    if cmp -s '${oldPlist}' "$HOME/Library/LaunchAgents/local.omnifocus-mcp-bridge.plist" &&
       cmp -s '${oldLauncher}' "$HOME/Library/Application Support/omnifocus-mcp-bridge/omnifocus-mcp-bridge.sh"; then
      echo "$1: old files" >&3
    else
      echo "$1: replaced files" >&3
    fi
  fi
}

case "$1" in
  print)
    [ -z "$PRINT_TEST_AGENT_STATUS" ] || exit "$PRINT_TEST_AGENT_STATUS"
    case "$(cat "$state" 2>/dev/null)" in
      removing)
        record_installed_files 'still loaded'
        rm "$state"
        ;;
      running)
        if [ -f '${path.join(temp, "old-release")}' ] && [ -d "$(cat '${path.join(temp, "old-release")}')" ]; then
          echo 'running-before-cleanup' >&3
        fi
        echo 'state = running'
        ;;
      *)
        record_installed_files 'removal confirmed'
        exit 113
        ;;
    esac
    ;;
  bootout)
    record_installed_files 'bootout'
    [ -f "$state" ] || exit 1
    [ "$KEEP_TEST_AGENT_LOADED" != 1 ] || exit 1
    if [ -f "$pidfile" ]; then
      kill "$(cat "$pidfile")"
      rm "$pidfile"
    fi
    echo removing > "$state"
    ;;
  bootstrap)
    [ ! -f "$state" ] || exit 1
    record_installed_files 'bootstrap'
    echo running > "$state"
    ;;
  kickstart)
    executable=$(plutil -extract ProgramArguments.0 raw "$plist")
    command=$(plutil -extract ProgramArguments.1 raw "$plist")
    cd "$(plutil -extract WorkingDirectory raw "$plist")" || exit 1
    for key in PATH XDG_CONFIG_HOME OMNIFOCUS_MCP_BRIDGE_ROOT OMNIFOCUS_MCP_BRIDGE_READY_FILE; do
      export "$key=$(plutil -extract EnvironmentVariables."$key" raw "$plist")"
    done
    export OMNIFOCUS_MCP_PORT="\${TEST_AGENT_PORT:-0}"
    "$executable" "$command" > "$state.out" 2> "$state.err" &
    echo "$!" > "$pidfile"
    ;;
esac
`,
      { mode: 0o755 },
    );
    await writeFile(
      path.join(bin, "osascript"),
      `#!${process.execPath}\n` +
        `const fs = require("node:fs");\n` +
        `const script = fs.readFileSync(process.argv.at(-1), "utf8");\n` +
        `fs.appendFileSync(${JSON.stringify(automationLog)}, script);\n` +
        `if (fs.existsSync(${JSON.stringify(path.join(temp, "deny-automation"))})) process.exit(1);\n` +
        `console.log(JSON.stringify({ success: true, total: 0, byStatus: {}, tasks: [], folders: {}, projects: {}, tags: {} }));\n`,
      { mode: 0o755 },
    );

    execFileSync(path.join(release, "scripts/generate-token.sh"), { env, cwd: temp });
    const tokenPath = path.join(env.XDG_CONFIG_HOME, "omnifocus-mcp-bridge/token");
    expect((await stat(tokenPath)).mode & 0o777).toBe(0o600);
    expect((await stat(path.dirname(tokenPath))).mode & 0o777).toBe(0o700);
    child = spawn(path.join(release, "scripts/run-server.sh"), { env, cwd: temp });
    const url = await waitForUrl(child);
    expect((await fetch(url)).status).toBe(401);
    client = new Client({ name: "release-test", version: "0.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(url, {
        requestInit: {
          headers: {
            authorization: `Bearer ${(await readFile(tokenPath, "utf8")).trim()}`,
          },
        },
      }),
    );
    expect(client.getServerVersion()?.version).toBe(version);
    const tools = (await client.listTools()).tools;
    expect(tools.map((tool) => tool.name)).toContain("dump_database");
    expect(tools.find((tool) => tool.name === "get_tasks")?.inputSchema).toMatchObject({
      required: ["source"],
      properties: {
        source: { enum: ["inbox", "flagged", "forecast", "tag", "custom"] },
      },
    });
    const invalidTaskRead = await client.callTool({
      name: "get_tasks",
      arguments: { source: "tag" },
    });
    expect(invalidTaskRead.isError).toBe(true);
    expect(invalidTaskRead.content).toContainEqual({
      type: "text",
      text: expect.stringContaining("tagName is required when source is tag"),
    });
    await expect(
      client.callTool({ name: "get_tasks", arguments: { source: "invalid" } }),
    ).resolves.toMatchObject({
      isError: true,
      content: [{ type: "text", text: expect.stringContaining("at source") }],
    });
    await expect(readFile(automationLog, "utf8")).rejects.toThrow();
    expect((await client.callTool({ name: "dump_database", arguments: {} })).isError).not.toBe(
      true,
    );
    expect(
      (await client.callTool({ name: "get_tasks", arguments: { source: "inbox" } })).isError,
    ).not.toBe(true);
    const check = await promisify(execFile)(
      path.join(release, "scripts/check-bridge.sh"),
      [url.href],
      { env, cwd: temp },
    );
    expect(check.stdout).toContain(version);
    expect(check.stdout).toContain("PASS: count_tasks");
    expect(check.stdout).not.toContain("Task Count");
    const scripts = await readFile(automationLog, "utf8");
    expect(scripts).toContain("Application('OmniFocus')");
    expect(scripts).toContain("omnifocusMcpTaskStatus");
    await expect(client.callTool({ name: "add_omnifocus_task", arguments: {} })).rejects.toThrow(
      /read_only is enabled/i,
    );
    await client.close();
    client = undefined;
    await stop(child);
    child = undefined;

    // Mock launchctl confines installation to a temporary home; plutil still validates real XML.
    await chmod(tokenPath, 0o644);
    expect(() =>
      execFileSync(path.join(release, "scripts/install-launch-agent.sh"), {
        env,
        cwd: temp,
        stdio: "pipe",
      }),
    ).toThrow();
    await expect(stat(launchLog)).rejects.toThrow();
    await chmod(tokenPath, 0o600);
    const configFile = path.join(env.XDG_CONFIG_HOME, "omnifocus-mcp-bridge/config.env");
    await writeFile(path.join(release, ".env"), "OMNIFOCUS_MCP_TOKEN_FILE=service-token\n");
    expect(() =>
      execFileSync(path.join(release, "scripts/install-launch-agent.sh"), {
        env,
        cwd: temp,
        stdio: "pipe",
      }),
    ).toThrow();
    await expect(stat(configFile)).rejects.toThrow();
    // Migrate settings from a previous direct-run release without copying .env into launchd.
    await writeFile(path.join(release, ".env"), "OMNIFOCUS_MCP_READ_ONLY=false\n");
    await chmod(tokenPath, 0o644);
    expect(() =>
      execFileSync(path.join(release, "scripts/install-launch-agent.sh"), {
        env,
        cwd: temp,
        stdio: "pipe",
      }),
    ).toThrow();
    await expect(stat(configFile)).rejects.toThrow();
    await chmod(tokenPath, 0o600);
    await chmod(path.dirname(tokenPath), 0o755);
    expect(() =>
      execFileSync(path.join(release, "scripts/install-launch-agent.sh"), {
        env,
        cwd: temp,
        stdio: "pipe",
      }),
    ).toThrow();
    await expect(stat(configFile)).rejects.toThrow();
    await chmod(path.dirname(tokenPath), 0o700);
    await mkdir(path.join(release, ".secrets"));
    await writeFile(path.join(release, ".secrets", "marker"), "do-not-archive\n");
    execFileSync(process.execPath, ["scripts/build-release.mjs", release], { cwd: root });
    expect(await readFile(path.join(release, ".env"), "utf8")).toContain("READ_ONLY=false");
    const archiveFiles = execFileSync("tar", ["-tzf", `${release}.tar.gz`]).toString();
    expect(archiveFiles).not.toMatch(/(?:^|\/)\.env(?:\n|$)/);
    expect(archiveFiles).not.toContain(".secrets");
    const install = promisify(execFile);
    const installer = path.join(release, "scripts/install-launch-agent.sh");
    const firstInstall = await install(installer, { env, cwd: temp });
    expect(firstInstall.stdout).toMatch(
      /macOS.*prompt[\s\S]*PASS: count_tasks[\s\S]*Installed and verified/,
    );
    expect(await readFile(configFile, "utf8")).toBe("OMNIFOCUS_MCP_READ_ONLY=false\n");
    expect((await stat(configFile)).mode & 0o777).toBe(0o600);
    const plistPath = path.join(env.HOME, "Library/LaunchAgents/local.omnifocus-mcp-bridge.plist");
    const plist = await readFile(plistPath, "utf8");
    const installedRelease = execFileSync(
      "plutil",
      ["-extract", "EnvironmentVariables.OMNIFOCUS_MCP_BRIDGE_ROOT", "raw", plistPath],
      { env },
    )
      .toString()
      .trim();
    expect(installedRelease).toContain(
      path.join(env.HOME, "Library/Application Support/omnifocus-mcp-bridge/releases"),
    );
    expect(await readdir(installedRelease)).not.toContain(".env");
    expect(await readdir(installedRelease)).not.toContain(".secrets");
    expect(plist).toContain(installedRelease.replaceAll("&", "&amp;"));
    expect(plist).toContain(env.XDG_CONFIG_HOME.replaceAll("&", "&amp;"));
    expect(plist).toContain(
      path.join(installedRelease, "omnifocus-mcp-bridge").replaceAll("&", "&amp;"),
    );
    expect(plist).not.toContain(release.replaceAll("&", "&amp;"));
    expect(plist).not.toContain("__REPO_ROOT__");
    expect(await readFile(launchLog, "utf8")).toContain("bootstrap");
    const launcher = path.join(
      env.HOME,
      "Library/Application Support/omnifocus-mcp-bridge/omnifocus-mcp-bridge.sh",
    );
    const installedLauncher = "#!/bin/sh\n# Launcher left by the previous install format.\n";
    await writeFile(launcher, installedLauncher);
    const reservation = createServer();
    await new Promise<void>((resolve) => reservation.listen(0, "127.0.0.1", resolve));
    const address = reservation.address();
    if (!address || typeof address === "string") throw new Error("No test port assigned");
    const port = address.port;
    await new Promise<void>((resolve) => reservation.close(() => resolve()));
    child = spawn(path.join(installedRelease, "omnifocus-mcp-bridge"), ["serve"], {
      env: {
        ...env,
        OMNIFOCUS_MCP_PORT: String(port),
      },
      cwd: installedRelease,
    });
    const tailscaleUrl = await waitForUrl(child);
    expect((await fetch(tailscaleUrl)).status).toBe(401);
    await stop(child);
    child = undefined;

    await rm(path.join(release, ".env"));
    // A legacy installed release may still hold the live settings in .env.
    await writeFile(path.join(installedRelease, ".env"), "OMNIFOCUS_MCP_READ_ONLY=true\n");
    await rm(configFile);
    const oldReleaseRecord = path.join(temp, "old-release");
    await writeFile(oldReleaseRecord, installedRelease);
    await writeFile(oldLauncher, installedLauncher);
    await writeFile(oldPlist, plist);

    for (const { printStatus, error } of [
      { printStatus: "112", error: "launchctl print exited 112" },
      { printStatus: "", error: "Timed out waiting" },
    ]) {
      await writeFile(launchLog, "");
      await expect(
        promisify(execFile)(path.join(release, "scripts/install-launch-agent.sh"), {
          env: { ...env, KEEP_TEST_AGENT_LOADED: "1", PRINT_TEST_AGENT_STATUS: printStatus },
          cwd: temp,
        }),
      ).rejects.toMatchObject({ stderr: expect.stringContaining(error) });
      expect(await readFile(plistPath, "utf8")).toBe(plist);
      expect(await readFile(launcher, "utf8")).toBe(installedLauncher);
      expect(await readdir(path.dirname(installedRelease))).toEqual([
        path.basename(installedRelease),
      ]);
      await expect(stat(configFile)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readFile(launchLog, "utf8")).not.toMatch(/^bootstrap /m);
    }

    await writeFile(launchLog, "");
    execFileSync(path.join(release, "scripts/install-launch-agent.sh"), { env, cwd: temp });
    expect((await readFile(launchLog, "utf8")).match(/^.+: (?:old|replaced) files$/gm)).toEqual([
      "bootout: old files",
      "still loaded: old files",
      "removal confirmed: old files",
      "bootstrap: replaced files",
    ]);
    expect(await readFile(launcher, "utf8")).toBe(installedLauncher);
    await rm(oldLauncher);
    await rm(oldPlist);
    await rm(oldReleaseRecord);
    const nextRelease = execFileSync(
      "plutil",
      ["-extract", "EnvironmentVariables.OMNIFOCUS_MCP_BRIDGE_ROOT", "raw", plistPath],
      { env },
    )
      .toString()
      .trim();
    expect(nextRelease).not.toBe(installedRelease);
    expect(await readdir(nextRelease)).not.toContain(".env");
    expect(await readFile(configFile, "utf8")).toBe("OMNIFOCUS_MCP_READ_ONLY=true\n");
    expect(await readFile(launchLog, "utf8")).toContain("running-before-cleanup");
    await expect(stat(installedRelease)).rejects.toThrow();

    const legacyRelease = path.join(path.dirname(nextRelease), "legacy-release");
    await mkdir(path.join(legacyRelease, "dist"), { recursive: true });
    await writeFile(path.join(legacyRelease, "package.json"), "{}");
    await writeFile(path.join(legacyRelease, "dist/tailscale-start.js"), "");

    const denyAutomation = path.join(temp, "deny-automation");
    await writeFile(denyAutomation, "");
    await expect(install(installer, { env, cwd: temp })).rejects.toMatchObject({
      code: 1,
      stdout: expect.stringContaining("MCP initialized"),
      stderr: expect.stringContaining("read from OmniFocus"),
    });
    expect((await stat(nextRelease)).isDirectory()).toBe(true);
    expect((await stat(legacyRelease)).isDirectory()).toBe(true);
    await rm(denyAutomation);

    // A source .env cannot enable Serve for an installed agent with private config set to false.
    await writeFile(configFile, "OMNIFOCUS_MCP_TAILSCALE_SERVE=false\n");
    await writeFile(path.join(release, ".env"), "OMNIFOCUS_MCP_TAILSCALE_SERVE=true\n");
    execFileSync(path.join(release, "scripts/install-launch-agent.sh"), { env, cwd: temp });
    await expect(stat(legacyRelease)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(tailscaleLog)).rejects.toThrow();
    await rm(path.join(release, ".env"));

    // Enabling Serve requires tailscale before the installer switches launchd.
    await writeFile(configFile, "OMNIFOCUS_MCP_TAILSCALE_SERVE=true\n");
    const previousPlist = await readFile(plistPath, "utf8");
    expect(() =>
      execFileSync(path.join(release, "scripts/install-launch-agent.sh"), {
        env,
        cwd: temp,
        stdio: "pipe",
      }),
    ).toThrow();
    expect(await readFile(plistPath, "utf8")).toBe(previousPlist);

    // The explicit local command stays local even when config enables Serve.
    child = spawn(path.join(release, "scripts/run-server.sh"), { env, cwd: temp });
    expect((await fetch(await waitForUrl(child))).status).toBe(401);
    await stop(child);
    child = undefined;

    await writeFile(
      path.join(bin, "tailscale"),
      `#!/bin/sh\nprintf '%s\\n' "$*" >> '${tailscaleLog}'\nif [ "$1" = serve ] && [ "$2" = status ]; then echo '{}'; fi\n`,
      { mode: 0o755 },
    );
    // The explicit Tailscale command forces registration even when config disables it.
    await writeFile(configFile, "OMNIFOCUS_MCP_TAILSCALE_SERVE=false\n");
    child = spawn(path.join(release, "scripts/run-tailscale.sh"), {
      env: { ...env, OMNIFOCUS_MCP_PORT: String(port) },
      cwd: temp,
    });
    expect((await fetch(await waitForUrl(child))).status).toBe(401);
    await stop(child);
    child = undefined;
    expect(await readFile(tailscaleLog, "utf8")).toContain(
      `serve --bg --set-path /omnifocus-mcp http://127.0.0.1:${port}/mcp`,
    );

    await writeFile(configFile, "OMNIFOCUS_MCP_TAILSCALE_SERVE=true\n");
    execFileSync(path.join(release, "scripts/install-launch-agent.sh"), {
      env: { ...env, TEST_AGENT_PORT: String(port) },
      cwd: temp,
    });
    const serveRelease = execFileSync(
      "plutil",
      ["-extract", "EnvironmentVariables.OMNIFOCUS_MCP_BRIDGE_ROOT", "raw", plistPath],
      { env },
    )
      .toString()
      .trim();
    expect((await stat(serveRelease)).isDirectory()).toBe(true);
    expect((await fetch(`http://127.0.0.1:${port}/mcp`)).status).toBe(401);
    expect((await readFile(tailscaleLog, "utf8")).match(/serve --bg --set-path/g)).toHaveLength(2);
  } finally {
    await client?.close();
    if (child) await stop(child);
    const pid = await readFile(path.join(temp, "launch.state.pid"), "utf8").catch(() => "");
    if (pid) killIfRunning(Number(pid));
    await rm(temp, { recursive: true, force: true });
  }
}, 60_000);

function killIfRunning(pid: number): void {
  try {
    process.kill(pid);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}

function waitForUrl(child: ChildProcessWithoutNullStreams): Promise<URL> {
  return new Promise((resolve, reject) => {
    let output = "";
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error(`Release startup timed out: ${output}`));
    }, 15_000);
    const onExit = () => {
      cleanup();
      reject(new Error(`Release exited: ${output}`));
    };
    const onData = (chunk: Buffer) => {
      output += chunk.toString();
      const match = output.match(/(?:listening on |local=)(http:\/\/\S+)/);
      if (match) {
        cleanup();
        resolve(new URL(match[1]));
      }
    };
    const cleanup = () => {
      clearTimeout(timeout);
      child.off("exit", onExit);
      child.stderr.off("data", onData);
    };
    child.once("exit", onExit);
    child.stderr.on("data", onData);
  });
}

async function stop(child: ChildProcessWithoutNullStreams): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    const timeout = setTimeout(() => child.kill("SIGKILL"), 5000);
    child.once("exit", () => {
      clearTimeout(timeout);
      resolve();
    });
    child.kill("SIGTERM");
  });
}
