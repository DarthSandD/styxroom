import { copyFile } from "node:fs/promises";
import path from "node:path";
import { build, type Plugin, type ViteDevServer } from "vite";
import react from "@vitejs/plugin-react";

// A sandboxed panel cannot load same-origin modules. Build its classic script separately,
// including in dev where the main app is never written to disk.
export function bundledTestingPlugin(): Plugin {
  const source = path.resolve(import.meta.dirname, "../../examples/plugins/testing");
  const protocol = path.resolve(import.meta.dirname, "../../packages/protocol/src");
  const files = ["panel.html", "styxroom-plugin.json"];
  const entry = path.resolve(import.meta.dirname, "src/testing-entry.tsx");
  let watcher: ViteDevServer["watcher"] | undefined;
  let watched = new Set<string>();
  let outDir: string;
  let buildQueue = Promise.resolve();
  async function bundle() {
    const inputs = new Set(files.map((file) => path.join(source, file)));
    await build({
      root: import.meta.dirname,
      configFile: false,
      plugins: [
        react(),
        watcher && {
          name: "styxroom-testing-panel-inputs",
          generateBundle() {
            // The nested build has its own module graph, separate from the app's HMR graph.
            for (const id of Array.from(this.getModuleIds())) {
              if (!path.isAbsolute(id) || id.includes("\0")) continue;
              const file = path.normalize(id.split("?")[0]);
              if (!file.split(path.sep).includes("node_modules")) inputs.add(file);
            }
          },
        },
      ],
      publicDir: false,
      logLevel: "warn",
      // Dev Vite and the first protocol compilation start concurrently.
      resolve: { alias: { "@styxroom/protocol": path.join(protocol, "index.ts") } },
      // The standalone panel embeds production React even under the Vite dev server.
      oxc: { jsx: { development: false } },
      define: { "process.env.NODE_ENV": JSON.stringify("production") },
      build: {
        outDir,
        emptyOutDir: true,
        lib: {
          entry,
          name: "TestingPanel",
          formats: ["iife"],
          fileName: () => "panel.js",
          cssFileName: "panel",
        },
      },
    });
    for (const file of files) await copyFile(path.join(source, file), path.join(outDir, file));
    if (watcher) {
      const added = Array.from(inputs).filter((file) => !watched.has(file));
      if (added.length) watcher.add(added);
      watched = inputs;
    }
  }
  return {
    name: "styxroom-testing-panel",
    apply: (_, env) => env.command === "build" || env.mode === "development",
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir, "bundled-plugins/testing");
    },
    async configureServer(server) {
      watcher = server.watcher;
      await bundle();
    },
    async handleHotUpdate({ file }) {
      if (watched.has(path.normalize(file))) {
        buildQueue = buildQueue.then(bundle, bundle);
        await buildQueue;
      }
    },
    async writeBundle() {
      await bundle();
    },
  };
}
