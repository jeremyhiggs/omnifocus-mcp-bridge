import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

describe("LaunchAgent scripts", () => {
  test("launch agent log script tails stdout and stderr logs", async () => {
    const script = await readFile(
      path.join(repoRoot, "scripts", "tail-launch-agent-logs.sh"),
      "utf8",
    );

    expect(script).toContain("$HOME/Library/Logs/omnifocus-mcp-bridge");
    expect(script).toContain("out.log");
    expect(script).toContain("err.log");
    expect(script).toContain("tail -n 200 -f");
  });

  test("launch agent template uses the local service shape", async () => {
    const template = await readFile(
      path.join(repoRoot, "launchd", "local.omnifocus-mcp-bridge.plist.template"),
      "utf8",
    );

    expect(template).toContain("<string>__LABEL__</string>");
    expect(template).toContain("<string>__WORKING_DIRECTORY__</string>");
    expect(template).toContain("<key>OMNIFOCUS_MCP_BRIDGE_ROOT</key>");
    expect(template).toContain("<string>__REPO_ROOT__</string>");
    expect(template).toContain("<string>__EXECUTABLE__</string>");
    expect(template).toContain("<string>serve</string>");
    expect(template).not.toContain("<string>__PNPM__</string>");
    expect(template).not.toContain("<string>start:tailscale</string>");
    expect(template).toContain("<key>RunAtLoad</key>");
    expect(template).toContain("<key>KeepAlive</key>");
  });

  test("launch agent installer renders and manages a user LaunchAgent", async () => {
    const script = await readFile(
      path.join(repoRoot, "scripts", "install-launch-agent.sh"),
      "utf8",
    );

    expect(script).toContain('LABEL="local.omnifocus-mcp-bridge"');
    expect(script).toContain('ROOT_DIR="$ROOT_DIR/release/omnifocus-mcp-bridge"');
    expect(script).not.toContain("require_command pnpm");
    expect(script).toContain(
      'SERVICE_DIR="$HOME/Library/Application Support/omnifocus-mcp-bridge"',
    );
    expect(script).toContain('plutil -insert ProgramArguments.0 -string "$BRIDGE_BIN"');
    expect(script).toContain('cp "$STAGED_PLIST" "$PLIST"');
    expect(script).toContain("$HOME/Library/LaunchAgents/$LABEL.plist");
    expect(script).toContain("wait_for_service_removal");
    expect(script).toContain('launchctl print "$GUI_DOMAIN/$LABEL"');
    expect(script).toContain("bootstrap_launch_agent");
    expect(script).toContain('launchctl bootstrap "$GUI_DOMAIN" "$PLIST"');
    expect(script).toContain("launchctl bootstrap");
    expect(script).toContain('launchctl kickstart "$GUI_DOMAIN/$LABEL"');
  });
});
