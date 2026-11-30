#!/usr/bin/env node
import { realpathSync, renameSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { loadConfig } from "./config.js";
import { parseRuntimeArgs } from "./runtime-args.js";
import { startBridge } from "./server.js";
import {
  assertPersistentTailscalePort,
  buildTailscaleServeArgs,
  checkTailscaleServePathAvailable,
  registerTailscaleServe,
  TAILSCALE_SERVE_PATH,
} from "./tailscale.js";
import { connectUpstream } from "./upstream.js";
import { BRIDGE_VERSION } from "./version.js";

export async function run(args: string[] = process.argv.slice(2)): Promise<void> {
  if (args.length === 1 && args[0] === "--version") {
    console.log(BRIDGE_VERSION);
    return;
  }
  const runtimeArgs = parseRuntimeArgs(args);
  const config = loadConfig(process.env, {
    verbose: runtimeArgs.verbose,
  });
  if (config.tailscaleServe) {
    if (config.host !== "127.0.0.1" && config.host !== "localhost") {
      throw new Error("Tailscale Serve mode requires OMNIFOCUS_MCP_HOST=127.0.0.1.");
    }
    assertPersistentTailscalePort(config.port);
  }

  const upstream = await connectUpstream(config.upstreamCommand, config.upstreamArgs);
  const runtime = await startBridge(config, upstream);
  if (config.tailscaleServe) {
    const serveArgs = buildTailscaleServeArgs(runtime);
    checkTailscaleServePathAvailable(runtime);
    registerTailscaleServe(runtime);
    console.error(
      `tailscale serve path=${TAILSCALE_SERVE_PATH} command=tailscale ${serveArgs.join(" ")}`,
    );
  }

  console.error(
    `omnifocus-mcp-bridge local=${runtime.url.href} version=${BRIDGE_VERSION} readOnly=${String(config.readOnly)} verbose=${String(config.verbose)} upstreamBin=${config.upstreamBinPath}`,
  );

  const readyFile = process.env.OMNIFOCUS_MCP_BRIDGE_READY_FILE;
  if (readyFile) {
    // Publish the actual endpoint after startup, including an OS-assigned port.
    const pending = `${readyFile}.tmp`;
    try {
      writeFileSync(pending, runtime.url.href, { mode: 0o600 });
      renameSync(pending, readyFile);
    } catch (error) {
      await Promise.allSettled([runtime.close(), rm(pending, { force: true })]);
      throw error;
    }
  }

  let shuttingDown = false;

  const shutdown = async (exitCode: number) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    await runtime.close();
    process.exit(exitCode);
  };

  upstream.onClose(() => {
    if (!shuttingDown) {
      console.error("upstream stdio MCP process exited; shutting down bridge");
      void shutdown(1);
    }
  });

  process.once("SIGINT", () => {
    void shutdown(0);
  });
  process.once("SIGTERM", () => {
    void shutdown(0);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  run().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
