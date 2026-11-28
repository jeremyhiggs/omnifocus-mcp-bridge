import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = path.resolve(process.argv[2] ?? path.join(root, "release", "omnifocus-mcp-bridge"));
const require = createRequire(import.meta.url);
const upstreamRoot = path.dirname(require.resolve("omnifocus-mcp-enhanced/package.json"));
const metadata = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
const nodeVersion = process.versions.node;
const nodeLicense = path.resolve(path.dirname(process.execPath), "..", "LICENSE");
const executableName = "omnifocus-mcp-bridge";
const releaseEntries = [
  executableName,
  "scripts",
  "launchd",
  "README.md",
  ".env.example",
  "package.json",
  "NODE-LICENSE.txt",
  "THIRD_PARTY_NOTICES.txt",
];

const options = {
  absWorkingDir: root,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node26",
  minify: true,
  metafile: true,
  legalComments: "eof",
  outExtension: { ".js": ".mjs" },
  // Bundled CommonJS dependencies still require Node builtins from ESM.
  banner: {
    js: 'import { createRequire as __bundleCreateRequire } from "node:module"; const require = __bundleCreateRequire(import.meta.url);',
  },
};

// Preserve the full license notices of packages included in either bundle.
async function writeNotices(bridge, upstream) {
  const packages = new Set();
  for (const input of [
    ...Object.keys(bridge.metafile.inputs),
    ...Object.keys(upstream.metafile.inputs),
  ]) {
    if (!input.includes("node_modules/")) continue;
    let directory = path.dirname(path.resolve(root, input));
    while (directory !== path.dirname(directory)) {
      try {
        const pkg = JSON.parse(await readFile(path.join(directory, "package.json"), "utf8"));
        if (pkg.name) {
          packages.add(directory);
          break;
        }
      } catch {
        /* Not a package root. */
      }
      directory = path.dirname(directory);
    }
  }
  const notices = [];
  for (const directory of [...packages].sort()) {
    const pkg = JSON.parse(await readFile(path.join(directory, "package.json"), "utf8"));
    const licenses = (await readdir(directory)).filter((name) =>
      /^(licen[cs]e|copying|notice)([._-]|$)/i.test(name),
    );
    notices.push(`${pkg.name}@${pkg.version} (${pkg.license ?? "see notices"})`);
    for (const name of licenses) notices.push(await readFile(path.join(directory, name), "utf8"));
  }
  await writeFile(path.join(output, "THIRD_PARTY_NOTICES.txt"), notices.join("\n\n"));
}

async function writeReleaseScripts() {
  await cp(path.join(root, "launchd"), path.join(output, "launchd"), { recursive: true });
  const scripts = path.join(output, "scripts");
  await mkdir(scripts);
  for (const name of [
    "install-launch-agent.sh",
    "restart-launch-agent.sh",
    "tail-launch-agent-logs.sh",
    "uninstall-launch-agent.sh",
  ]) {
    await cp(path.join(root, "scripts", name), path.join(scripts, name));
  }
  for (const [name, prefix, command] of [
    ["run-server.sh", "export OMNIFOCUS_MCP_TAILSCALE_SERVE=false\n", "serve"],
    ["run-tailscale.sh", "export OMNIFOCUS_MCP_TAILSCALE_SERVE=true\n", "serve"],
    ["generate-token.sh", "", "token"],
    ["check-bridge.sh", "", "check"],
  ]) {
    await writeFile(
      path.join(scripts, name),
      `#!/bin/sh
set -eu
ROOT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
cd "$ROOT_DIR"
${prefix}exec "$ROOT_DIR/${executableName}" ${command} "$@"
`,
      { mode: 0o755 },
    );
  }
}

async function buildExecutable(staging) {
  const assetsDir = path.join(staging, "assets");
  const bridge = await build({
    ...options,
    entryPoints: ["src/tailscale-start.ts", "src/generate-token.ts", "src/check-bridge.ts"],
    outdir: path.join(assetsDir, "dist"),
  });
  const upstream = await build({
    ...options,
    entryPoints: [path.join(upstreamRoot, "dist", "server.js")],
    outfile: path.join(assetsDir, "upstream", "dist", "server.mjs"),
  });
  // Preserve the upstream server's relative paths inside the SEA virtual filesystem.
  await cp(
    path.join(upstreamRoot, "dist", "utils", "omnifocusScripts"),
    path.join(assetsDir, "upstream", "utils", "omnifocusScripts"),
    { recursive: true },
  );
  await cp(
    path.join(upstreamRoot, "package.json"),
    path.join(assetsDir, "upstream", "package.json"),
  );

  const main = path.join(root, "scripts", "sea-entry.mjs");
  const assets = Object.fromEntries(
    (await readdir(assetsDir, { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const file = path.join(entry.parentPath, entry.name);
        return [path.relative(assetsDir, file), file];
      }),
  );
  const hash = createHash("sha256").update(metadata.version).update(nodeVersion);
  hash.update(await readFile(main));
  for (const name of Object.keys(assets).sort()) {
    hash.update(name).update(await readFile(assets[name]));
  }
  for (const directory of ["scripts", "launchd"]) {
    for (const name of (await readdir(path.join(output, directory))).sort()) {
      hash
        .update(`${directory}/${name}`)
        .update(await readFile(path.join(output, directory, name)));
    }
  }
  const packageFile = path.join(output, "package.json");
  await writeFile(
    packageFile,
    `${JSON.stringify(
      {
        name: metadata.name,
        version: metadata.version,
        buildId: hash.digest("hex").slice(0, 12),
      },
      null,
      2,
    )}\n`,
  );
  assets["package.json"] = packageFile;

  const config = path.join(staging, "sea.json");
  const executable = path.join(staging, executableName);
  await writeFile(
    config,
    JSON.stringify({
      main,
      mainFormat: "module",
      output: executable,
      assets,
      useVfs: true,
      execArgvExtension: "none",
      disableExperimentalSEAWarning: true,
    }),
  );
  execFileSync(process.execPath, ["--build-sea", config], {
    stdio: "inherit",
  });
  execFileSync("/usr/bin/codesign", [
    "--force",
    "--sign",
    "-",
    "--identifier",
    "local.omnifocus-mcp-bridge",
    executable,
  ]);
  await cp(nodeLicense, path.join(output, "NODE-LICENSE.txt"));
  await writeNotices(bridge, upstream);
  await rename(executable, path.join(output, executableName));
}

if (process.platform !== "darwin" || process.arch !== "arm64") {
  throw new Error(
    "Build the single-executable release with native arm64 Node.js on an Apple Silicon Mac.",
  );
}
await mkdir(output, { recursive: true });
// Keep local .env and remove files generated by older release formats.
for (const directory of ["dist", "upstream", "scripts", "launchd"]) {
  await rm(path.join(output, directory), { recursive: true, force: true });
}
await writeReleaseScripts();
await cp(path.join(root, ".env.example"), path.join(output, ".env.example"));
await cp(path.join(root, "README.md"), path.join(output, "README.md"));
const staging = await mkdtemp(path.join(output, ".sea-"));
try {
  await buildExecutable(staging);
} finally {
  await rm(staging, { recursive: true, force: true });
}
const archive = `${output}.tar.gz`;
execFileSync("tar", [
  "-czf",
  archive,
  "-C",
  path.dirname(output),
  ...releaseEntries.map((name) => `${path.basename(output)}/${name}`),
]);
console.log(
  `Release ready: ${path.relative(root, output)} and ${path.relative(root, archive)} (Apple Silicon, Node.js ${nodeVersion} SEA)`,
);
