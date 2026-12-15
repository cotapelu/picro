// config-types — kiểu dùng chung cho bảng cấu hình (config-filter) và UI.
// Nằm ở ui-shared để logic lọc (thuần) không phụ import tầng view.

export type ConfigWriteScope = "global" | "project";
export type ProjectOverrideState = "inherit" | "load" | "unload";
export type ResourceType = "extensions" | "skills" | "prompts" | "themes";

export interface ResourceItem {
  path: string;
  enabled: boolean;
  resourceType: ResourceType;
  /** Tên hiển thị (vd "extension.ts"). */
  displayName: string;
  /** Nguồn: "npm:...", "git:...", "auto", "builtin", "local". */
  source: string;
  scope: "user" | "project" | "temporary";
  origin: "package" | "top-level";
  baseDir?: string;
}

export interface ResourceSubgroup {
  type: ResourceType;
  label: string;
  items: ResourceItem[];
}

export interface ResourceGroup {
  label: string;
  scope: "user" | "project" | "temporary";
  origin: "package" | "top-level";
  source: string;
  subgroups: ResourceSubgroup[];
}

/** Danh sách phẳng để điều hướng: nhóm / nhóm con / mục. */
export type FlatEntry =
  | { type: "group"; group: ResourceGroup }
  | { type: "subgroup"; subgroup: ResourceSubgroup; group: ResourceGroup }
  | { type: "item"; item: ResourceItem };
