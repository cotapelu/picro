// SPDX-License-Identifier: Apache-2.0

/**
 * Session Picker for --resume flag (CLI mode).
 * Uses readline to select a session from the current project.
 */

import * as readline from 'node:readline';
import type { SessionInfo } from "../session/session-manager.js";
import { getLogger } from '../observability/logger.js';
const logger = getLogger('picro');

/** Sessions loader function type */
export type SessionsLoader = (onProgress?: (info: SessionInfo) => void) => Promise<SessionInfo[]>;

/** Show CLI session selector and return selected session path or null if cancelled */

const MAX_DISPLAY_NAME_LENGTH = 50;

export async function selectSession(
  sessionsLoader: SessionsLoader
): Promise<string | null> {
  const sessions = await sessionsLoader();

  if (sessions.length === 0) {
    logger.info("No sessions found.");
    return null;
  }

  // Display sessions as a numbered list
  logger.info("\nAvailable sessions:");
  sessions.forEach((session, index) => {
    const displayName = session.name || session.firstMessage?.substring(0, MAX_DISPLAY_NAME_LENGTH) || session.id;
    logger.info(`  ${index + 1}) ${displayName} (${session.cwd})`);
  });
  logger.info("  0) Cancel\n");

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  return new Promise((resolve) => {
    rl.question("Select session number: ", (answer) => {
      rl.close();
      const num = parseInt(answer, 10);
      if (num === 0) {
        resolve(null);
      } else if (num >= 1 && num <= sessions.length) {
        const selected = sessions[num - 1];
        if (selected !== undefined) {
          resolve(selected.path);
        } else {
          resolve(null);
        }
      } else {
        logger.info("Invalid selection.");
        resolve(null);
      }
    });
  });
}
