// SPDX-License-Identifier: Apache-2.0
/**
 * Settings Validator - Validate settings values to prevent invalid configurations
 */

import type { Settings } from './settings-manager.js';

/**
 * Validation error
 */
export interface SettingsValidationError {
  field: string;
  message: string;
}

/**
 * Validate settings object
 * @returns empty array if valid, otherwise list of errors
 */
function pushError(errors: SettingsValidationError[], field: string, message: string): void {
  errors.push({ field, message });
}

function validateString(
  errors: SettingsValidationError[],
  value: unknown,
  field: string,
): void {
  if (value !== undefined && typeof value !== 'string') {
    pushError(errors, field, 'must be a string');
  }
}

function validateEnum(
  errors: SettingsValidationError[],
  value: unknown,
  field: string,
  allowed: string[],
): void {
  if (value !== undefined && !allowed.includes(value as string)) {
    pushError(errors, field, `must be one of ${allowed.join(', ')}`);
  }
}

function validateNonNegativeNumber(
  errors: SettingsValidationError[],
  value: unknown,
  field: string,
): void {
  if (value !== undefined && (typeof value !== 'number' || value < 0)) {
    pushError(errors, field, 'must be a non-negative number');
  }
}

function validatePositiveNumber(
  errors: SettingsValidationError[],
  value: unknown,
  field: string,
): void {
  if (value !== undefined && (typeof value !== 'number' || value <= 0)) {
    pushError(errors, field, 'must be a positive number');
  }
}

function validateBoolean(
  errors: SettingsValidationError[],
  value: unknown,
  field: string,
): void {
  if (value !== undefined && typeof value !== 'boolean') {
    pushError(errors, field, 'must be a boolean');
  }
}

export function validateSettings(settings: Settings): SettingsValidationError[] {
  const errors: SettingsValidationError[] = [];

  validateString(errors, settings.defaultProvider, 'defaultProvider');
  validateString(errors, settings.defaultModel, 'defaultModel');
  validateEnum(errors, settings.steeringMode, 'steeringMode', ['all', 'one-at-a-time']);
  validateEnum(errors, settings.transport, 'transport', ['sse', 'websocket', 'polling']);
  validateEnum(errors, settings.followUpMode, 'followUpMode', ['all', 'one-at-a-time']);

  if (settings.compaction) {
    validateBoolean(errors, settings.compaction.enabled, 'compaction.enabled');
    validateNonNegativeNumber(errors, settings.compaction.reserveTokens, 'compaction.reserveTokens');
    validateNonNegativeNumber(errors, settings.compaction.keepRecentTokens, 'compaction.keepRecentTokens');
  }

  if (settings.branchSummary) {
    validateNonNegativeNumber(errors, settings.branchSummary.reserveTokens, 'branchSummary.reserveTokens');
    validateBoolean(errors, settings.branchSummary.skipPrompt, 'branchSummary.skipPrompt');
  }

  if (settings.retry) {
    validateBoolean(errors, settings.retry.enabled, 'retry.enabled');
    validateNonNegativeNumber(errors, settings.retry.maxRetries, 'retry.maxRetries');
    validatePositiveNumber(errors, settings.retry.baseDelayMs, 'retry.baseDelayMs');
    validatePositiveNumber(errors, settings.retry.maxDelayMs, 'retry.maxDelayMs');
  }

  if (settings.terminal) {
    validateBoolean(errors, settings.terminal.showImages, 'terminal.showImages');
    validatePositiveNumber(errors, settings.terminal.imageWidthCells, 'terminal.imageWidthCells');
    validateBoolean(errors, settings.terminal.clearOnShrink, 'terminal.clearOnShrink');
    validateBoolean(errors, settings.terminal.showTerminalProgress, 'terminal.showTerminalProgress');
  }

  if (settings.images) {
    validateBoolean(errors, settings.images.autoResize, 'images.autoResize');
    validateBoolean(errors, settings.images.blockImages, 'images.blockImages');
  }

  validateEnum(errors, settings.defaultThinkingLevel, 'defaultThinkingLevel', ['off', 'minimal', 'low', 'medium', 'high', 'xhigh']);

  return errors;
}

/**
 * Validate settings and throw if invalid
 */
export function validateOrThrow(settings: Settings): void {
  const errors = validateSettings(settings);
  if (errors.length > 0) {
    const messages = errors.map(e => `${e.field}: ${e.message}`).join('; ');
    throw new Error(`Invalid settings: ${messages}`);
  }
}
