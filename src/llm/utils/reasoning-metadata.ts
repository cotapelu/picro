// SPDX-License-Identifier: Apache-2.0
/**
 * Reasoning metadata collected during streaming before block finalization.
 * Captures provider-specific reasoning fields (details, opaque, field name)
 * for session replay and transparency.
 */

export const REASONING_FIELDS: readonly string[] = [
  'reasoning_content',
  'reasoning',
  'reasoning_text',
];

export type ReasoningField = (typeof REASONING_FIELDS)[number];

export interface ReasoningDetail {
  readonly type: 'reasoning.summary' | 'reasoning.encrypted' | 'reasoning.text';
  readonly id?: string | null;
  readonly format?: string | null;
  readonly index?: number | null;
  readonly summary?: string;
  readonly data?: string;
  readonly text?: string;
  readonly signature?: string | null;
}

export type ThinkingSignature =
  | { readonly kind: 'field'; readonly field: ReasoningField }
  | { readonly kind: 'details'; readonly details: readonly ReasoningDetail[] }
  | { readonly kind: 'opaque'; readonly field: ReasoningField | undefined; readonly opaque: string };

export class ReasoningMetadataCollector {
  private details: ReasoningDetail[] | undefined;
  private field: ReasoningField | undefined;
  private opaque: string | undefined;

  addDetail(detail: ReasoningDetail): void {
    if (this.details === undefined) {
      this.details = [];
    }
    this.details.push(detail);
  }

  addField(field: ReasoningField): void {
    if (this.field === undefined) {
      this.field = field;
    }
  }

  addOpaque(opaque: string): void {
    if (this.opaque === undefined) {
      this.opaque = opaque;
    }
  }

  get hasMetadata(): boolean {
    return this.details !== undefined || this.field !== undefined || this.opaque !== undefined;
  }

  encodeSignature(): ThinkingSignature {
    if (this.details !== undefined) {
      return { kind: 'details', details: [...this.details] };
    }
    if (this.opaque !== undefined) {
      return { kind: 'opaque', field: this.field, opaque: this.opaque };
    }
    if (this.field !== undefined) {
      return { kind: 'field', field: this.field };
    }
    const fallbackField = REASONING_FIELDS[0];
    if (fallbackField === undefined) {
      throw new Error("REASONING_FIELDS không được rỗng");
    }
    return { kind: 'field', field: fallbackField };
  }

  reset(): void {
    this.details = undefined;
    this.field = undefined;
    this.opaque = undefined;
  }
}

export function createReasoningMetadataCollector(): ReasoningMetadataCollector {
  return new ReasoningMetadataCollector();
}

export function findReasoningField(deltaFields: Record<string, unknown>): ReasoningField | undefined {
  for (const field of REASONING_FIELDS) {
    const value = deltaFields[field];
    if (typeof value === 'string' && value.length > 0) {
      return field;
    }
  }
  return undefined;
}

export type ReasoningCollectorType = {
  encodeSignature(): ThinkingSignature;
  addField(field: string): void;
  addOpaque(opaque: string): void;
};
