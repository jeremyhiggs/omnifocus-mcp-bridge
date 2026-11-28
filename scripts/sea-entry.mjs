const [command, ...args] = process.argv.slice(2);

try {
  switch (command) {
    case "--version":
      await (await import("./dist/index.mjs")).run(["--version"]);
      break;
    case "serve-local":
      await (await import("./dist/index.mjs")).run(args);
      break;
    case "serve-tailnet":
      process.env.OMNIFOCUS_MCP_TAILSCALE_SERVE = "true";
      await (await import("./dist/tailscale-start.mjs")).run(args);
      break;
    case "serve":
      await (await import("./dist/tailscale-start.mjs")).run(args);
      break;
    case "upstream":
      await import("./upstream/dist/server.mjs");
      break;
    case "check":
      await (await import("./dist/check-bridge.mjs")).run(args);
      break;
    case "token":
      (await import("./dist/generate-token.mjs")).run(args);
      break;
    default:
      console.error("Usage: omnifocus-mcp-bridge serve | check | token | --version");
      process.exitCode = command === "--help" ? 0 : 1;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
