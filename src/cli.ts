#!/usr/bin/env node

// Launcher script that starts the main application.
// Uses dynamic import to load the main module.
import { getLogger } from './observability/logger.js';
const logger = getLogger('picro');
import("./main.js").catch((err: unknown) => {
  logger.error("Failed to start picro:", { error: err });
  process.exit(1);
});
