// SPDX-License-Identifier: Apache-2.0
/**
 * Tracking các field đã modified trong phiên (tách từ settings-manager.ts —
 * Iteration 92, file-level max-lines). Tách bạch ràng: global vs project scope,
 * kèm nested key; snapshot trước khi xếp hàng ghi để không bị mutation chen.
 */
import type { Settings, SettingsScope } from './settings-types.js';

export interface ModifiedSnapshot {
  fields: Set<keyof Settings>;
  nested: Map<keyof Settings, Set<string>>;
}

export class ModifiedFieldsTracker {
  private globalFields = new Set<keyof Settings>();
  private globalNested = new Map<keyof Settings, Set<string>>();
  private projectFields = new Set<keyof Settings>();
  private projectNested = new Map<keyof Settings, Set<string>>();

  mark(field: keyof Settings, nestedKey?: string): void {
    this.globalFields.add(field);
    if (nestedKey) {
      let nested = this.globalNested.get(field);
      if (nested === undefined) {
        nested = new Set();
        this.globalNested.set(field, nested);
      }
      nested.add(nestedKey);
    }
  }

  markProject(field: keyof Settings, nestedKey?: string): void {
    this.projectFields.add(field);
    if (nestedKey) {
      let nested = this.projectNested.get(field);
      if (nested === undefined) {
        nested = new Set();
        this.projectNested.set(field, nested);
      }
      nested.add(nestedKey);
    }
  }

  clearScope(scope: SettingsScope): void {
    if (scope === "global") {
      this.globalFields.clear();
      this.globalNested.clear();
      return;
    }
    this.projectFields.clear();
    this.projectNested.clear();
  }

  clearAll(): void {
    this.clearScope("global");
    this.clearScope("project");
  }

  /** Snapshot eager (set + clone map) cho write queue — không giữ reference live. */
  snapshotGlobal(): ModifiedSnapshot {
    return {
      fields: new Set(this.globalFields),
      nested: this.cloneNested(this.globalNested),
    };
  }

  snapshotProject(): ModifiedSnapshot {
    return {
      fields: new Set(this.projectFields),
      nested: this.cloneNested(this.projectNested),
    };
  }

  private cloneNested(source: Map<keyof Settings, Set<string>>): Map<keyof Settings, Set<string>> {
    const snapshot = new Map<keyof Settings, Set<string>>();
    for (const [key, value] of source.entries()) {
      snapshot.set(key, new Set(value));
    }
    return snapshot;
  }
}