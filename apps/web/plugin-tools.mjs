import { mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "vite";
import { PLUGIN_MANIFEST_FILE, pluginManifestSchema, satisfiesEngine } from "@styxroom/protocol";

/** Use the exact server parser. Never load code from the plugin being checked. */
export async function checkPlugin(directory) {
  const root = await realpath(directory);
  const manifest = pluginManifestSchema.parse(
    JSON.parse(await readFile(path.join(root, PLUGIN_MANIFEST_FILE), "utf8")),
  );
  if (manifest.id !== path.basename(directory)) throw Error("Folder name must match plugin id");
  const { version } = JSON.parse(
    await readFile(new URL("../../packages/styxroom/package.json", import.meta.url), "utf8"),
  );
  if (!satisfiesEngine(version, manifest.engines.styxroom))
    throw Error("Incompatible StyxRoom version " + version);
  for (const panel of manifest.contributes.panels) {
    const entry = await realpath(path.join(root, panel.entry));
    if (!entry.startsWith(root + path.sep) || !(await stat(entry)).isFile())
      throw Error("Invalid entry " + panel.entry);
  }
  return manifest;
}

export async function createPlugin(directory) {
  const id = path.basename(directory);
  const manifest = {
    apiVersion: 2,
    id,
    name: id,
    version: "0.1.0",
    engines: { styxroom: ">=0.1.0" },
    permissions: ["records:read", "records:write"],
    contributes: {
      panels: [{ id: "main", title: "Notes", entry: "panel.html", placement: "side-tab" }],
      resources: [
        {
          name: "notes",
          fields: [{ name: "title", type: "text", required: true, maxLength: 120 }],
          actions: [{ name: "add", operation: "create", fields: ["title"] }],
        },
      ],
    },
  };
  pluginManifestSchema.parse(manifest);
  // Build a self-contained classic script, usable even in an opaque-origin iframe.
  const bundle = await build({
    configFile: false,
    publicDir: false,
    logLevel: "error",
    build: {
      write: false,
      minify: false,
      lib: {
        entry: path.resolve(import.meta.dirname, "../../packages/protocol/src/plugin-sdk.ts"),
        formats: ["iife"],
        name: "StyxRoom",
      },
    },
  });
  const script = (Array.isArray(bundle) ? bundle[0] : bundle).output.find(
    (chunk) => chunk.type === "chunk" && chunk.isEntry,
  );
  if (!script) throw Error("Could not bundle the SDK");
  await mkdir(directory);
  const put = (file, content) => writeFile(path.join(directory, file), content, { flag: "wx" });
  await put(PLUGIN_MANIFEST_FILE, JSON.stringify(manifest, null, 2) + "\n");
  await put("sdk.js", script.code);
  await put(
    "panel.html",
    `<!doctype html>
<meta charset="utf-8">
<title>Notes</title>
<style>body {font: 14px system-ui; color-scheme: light dark; background: Canvas; color: CanvasText; overflow-wrap:anywhere}</style>
<main>Loading…</main>
<script src="sdk.js"></script>
<script src="panel.js"></script>
`,
  );
  await put(
    "panel.js",
    `const styx = StyxRoom.createPluginClient();
const view = document.querySelector("main");
async function render() {
  const page = await styx.records.list({ resource: "notes" });
  view.textContent = page.records.map(r => r.data.title).join(" · ") || "No notes yet";
}
function showError(error) { view.textContent = error.message; }
styx.events.subscribe(() => render().catch(showError)).then(render).catch(showError);
`,
  );
  return checkPlugin(directory);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, folder] = process.argv.slice(2);
  try {
    if (!folder || !["create", "check"].includes(command))
      throw Error("Usage: pnpm plugin <create|check> <directory>");
    const root = path.resolve(folder);
    const manifest = await (command === "create" ? createPlugin : checkPlugin)(root);
    process.stdout.write(`${manifest.id} v${manifest.version} · API ${manifest.apiVersion} · OK\n`);
  } catch (error) {
    process.stderr.write((error instanceof Error ? error.message : String(error)) + "\n");
    process.exitCode = 1;
  }
}
