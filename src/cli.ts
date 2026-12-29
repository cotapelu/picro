#!/usr/bin/env node
/* eslint-disable no-console */
// Launcher script that starts the main application.
// Uses dynamic import to load the main module.
import("./main.js").catch((err: unknown) => {
  console.error("Failed to start picro:", err);
  process.exit(1);
});
