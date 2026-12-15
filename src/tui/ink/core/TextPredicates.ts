// TextPredicates.ts — logic thuần đã chuyển sang ui-shared/fuzzy/TextPredicates.ts.
// File này chỉ là shim re-export để các importer nội bộ core/ (vd Autocomplete.ts,
// thuộc phạm vi KHÔNG đụng của bước refactor) tiếp tục `import "./TextPredicates.js"`.
export * from "../../../ui-shared/fuzzy/TextPredicates.js";