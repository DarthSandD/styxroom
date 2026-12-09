import { defineConfig } from "vitest/config";
import viteConfig from "./vite.config";

// Reuse the Vite config (plugins, __STYX_FEEDBACK_BUILD__) and only add the test timeout.
export default defineConfig({
  ...viteConfig,
  test: { testTimeout: 30_000 },
});
