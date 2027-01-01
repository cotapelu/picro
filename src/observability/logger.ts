/**
 * Structured JSON Logger with Correlation IDs
 * ORDER.md §11: Logging, Correlation, Metrics
 */

import { randomUUID } from 'node:crypto';

export type LogLevel = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';

export interface LogContext {
  requestId?: string;
  traceId?: string;
  userId?: string;
  sessionId?: string;
  method?: string;
  path?: string;
  status?: number;
  durationMs?: number;
  [key: string]: unknown;
}

export interface LogEntry {
  timestamp: string;
  level: LogLevel;
  service: string;
  message: string;
  context: LogContext;
}

/** Redact sensitive fields from logs */
const REDACT_FIELDS = new Set([
  'authorization',
  'cookie',
  'password',
  'token',
  'secret',
  'creditCard',
  'apikey',
  'api_key',
  'access_token',
  'refresh_token',
  'jwt',
  'bearer',
]);

function redact(obj: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    const lowerKey = key.toLowerCase();
    if (REDACT_FIELDS.has(lowerKey) || lowerKey.includes('password') || lowerKey.includes('secret')) {
      result[key] = '[REDACTED]';
    } else if (value !== null && value !== undefined && typeof value === 'object' && !Array.isArray(value)) {
      result[key] = redact(value as Record<string, unknown>);
    } else {
      result[key] = value;
    }
  }
  return result;
}

class Logger {
  private service: string;
  private minLevel: LogLevel;
  private levels: Record<LogLevel, number> = { DEBUG: 0, INFO: 1, WARN: 2, ERROR: 3 };

  constructor(service: string, minLevel: LogLevel = 'INFO') {
    this.service = service;
    this.minLevel = minLevel;
  }

  private shouldLog(level: LogLevel): boolean {
    return this.levels[level] >= this.levels[this.minLevel];
  }

  private formatEntry(level: LogLevel, message: string, context: LogContext = {}): LogEntry {
    return {
      timestamp: new Date().toISOString(),
      level,
      service: this.service,
      message,
      context: redact({
        ...context,
        requestId: context.requestId ?? randomUUID(),
      }),
    };
  }

  private write(entry: LogEntry): void {
    const output = JSON.stringify(entry);
    if (entry.level === 'ERROR' || entry.level === 'WARN') {
      process.stderr.write(output + '\n');
    } else {
      process.stdout.write(output + '\n');
    }
  }

  debug(message: string, context?: LogContext): void {
    if (this.shouldLog('DEBUG')) this.write(this.formatEntry('DEBUG', message, context));
  }

  info(message: string, context?: LogContext): void {
    if (this.shouldLog('INFO')) this.write(this.formatEntry('INFO', message, context));
  }

  warn(message: string, context?: LogContext): void {
    if (this.shouldLog('WARN')) this.write(this.formatEntry('WARN', message, context));
  }

  error(message: string, context?: LogContext): void {
    if (this.shouldLog('ERROR')) this.write(this.formatEntry('ERROR', message, context));
  }

  /** Create child logger with additional context */
  child(context: LogContext): Logger {
    const child = new Logger(this.service, this.minLevel);
    const originalWrite = child.write.bind(child);
    child.write = (entry: LogEntry) => {
      originalWrite({ ...entry, context: { ...context, ...entry.context } });
    };
    return child;
  }
}

/** Global logger instance */
let globalLogger: Logger | null = null;

export function getLogger(service: string = 'picro', minLevel?: LogLevel): Logger {
  if (!globalLogger) {
    const level = (process.env["LOG_LEVEL"] as LogLevel) ?? minLevel ?? 'INFO';
    globalLogger = new Logger(service, level);
  }
  return globalLogger;
}

export function setGlobalLogger(logger: Logger): void {
  globalLogger = logger;
}

/** Correlation ID middleware helper */
export function generateCorrelationId(): string {
  return randomUUID();
}

export function getCorrelationId(headers: Record<string, string | undefined>): string {
  return (
    headers['x-request-id'] ??
    headers['x-correlation-id'] ??
    headers['x-trace-id'] ??
    generateCorrelationId()
  );
}

export default Logger;