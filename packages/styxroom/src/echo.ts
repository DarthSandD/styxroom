#!/usr/bin/env node
import { run } from "./run.js";

run("echo").catch((error: unknown) => {
  console.error(`[styx] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
