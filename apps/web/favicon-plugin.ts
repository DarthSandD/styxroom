import { readFileSync } from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";

export function styxFavicon(): Plugin {
  const moduleId = "\0styx-favicon";
  let source: string;
  return {
    name: "styx-favicon",
    configResolved(config) {
      source = path.join(config.publicDir, "favicon.svg");
    },
    resolveId(id) {
      if (id === "virtual:styx-favicon") return moduleId;
    },
    load(id) {
      if (id !== moduleId) return;
      this.addWatchFile(source);
      return `export default ${JSON.stringify(readFileSync(source, "utf8"))};`;
    },
  };
}
