// Table - hiển thị bảng dữ liệu trong terminal bằng Ink primitives (Box, Text).
// Không phụ thuộc ink-table do vấn đề tương thích kiểu TypeScript với NodeNext.
//
// Ví dụ:
//   <Table
//     columns={[{ key: "id", name: "ID" }, { key: "provider", name: "Provider" }]}
//     data={[{ id: "gpt-4o", provider: "openai" }]}
//   />


import React, { useMemo } from "react";
import { Box, Text, useWindowSize } from "ink";
import { fg } from "../theme/index.js";

const DEFAULT_TERM_COLS = 80;
export interface TableColumn {
  key: string;
  name: string;
  width?: number;
  alignment?: "left" | "center" | "right";
}

export interface TableRow {
  [key: string]: string | number | boolean | null | undefined;
}

export interface TableProps {
  columns: TableColumn[];
  data: TableRow[];
  width?: number;
  cellRenderer?: (rowIndex: number, columnKey: string, value: string) => React.ReactNode;
  headerRenderer?: (column: TableColumn) => React.ReactNode;
}

const DEFAULT_TABLE_WIDTH = 80;

function computeColumnWidths(
  columns: TableColumn[],
  data: TableRow[],
  totalWidth: number,
): number[] {
  const minWidths = columns.map((c) => Math.max(c.name.length, c.width ?? 0));
  const dataWidths = columns.map((_, ci) => {
    const col = columns[ci];
    if (col === undefined) return 0;
    const key = col.key;
    return Math.max(...data.map((row) => String(row[key] ?? "").length), 0);
  });
  const combined = columns.map((_, ci) => Math.max(minWidths[ci] ?? 0, dataWidths[ci] ?? 0));

  const totalMin = combined.reduce((a, b) => a + b, 0);
  const padding = columns.length * 2;
  const available = totalWidth - padding;

  if (totalMin >= available) return combined;

  const extra = available - totalMin;
  return combined.map((w) => w + Math.floor(extra / combined.length));
}

function formatCell(
  value: string,
  width: number,
  alignment: "left" | "center" | "right",
): string {
  if (alignment === "right") return value.padStart(width);
  if (alignment === "center") {
    const pad = Math.max(0, width - value.length);
    const left = Math.floor(pad / 2);
    const right = pad - left;
    return " ".repeat(left) + value + " ".repeat(right);
  }
  return value.padEnd(width);
}

export const TableComponent: React.FC<TableProps> = ({
  columns,
  data,
  width: propWidth,
  cellRenderer,
  headerRenderer,
}) => {
  const { columns: termCols } = useWindowSize();
  const totalWidth = propWidth ?? Math.min(DEFAULT_TABLE_WIDTH, termCols ?? DEFAULT_TERM_COLS);
  const colWidths = useMemo(() => computeColumnWidths(columns, data, totalWidth), [
    columns,
    data,
    totalWidth,
  ]);

  const separator = <Text>{fg("muted", "─".repeat(totalWidth))}</Text>;
  const headerRow = renderHeaderRow(columns, colWidths, headerRenderer, totalWidth);
  const bodyRows = data.map((row, ri) => renderBodyRow(row, ri, columns, colWidths, cellRenderer, totalWidth));

  return (
    <Box flexDirection="column" width={totalWidth}>
      {headerRow}
      {separator}
      {bodyRows}
    </Box>
  );
};

/** Render hàng tiêu đề của bảng. */
function renderHeaderRow(
  columns: any[],
  colWidths: number[],
  headerRenderer: any,
  totalWidth: number,
): React.JSX.Element {
  return (
    <Box flexDirection="row" width={totalWidth}>
      {columns.map((col, ci) => {
        const rendered = headerRenderer ? headerRenderer(col) : col.name;
        const text = typeof rendered === "string" ? rendered : String(rendered ?? col.name);
        const formatted = formatCell(text, colWidths[ci] ?? 0, col.alignment ?? "left");
        return (
          <React.Fragment key={`th-${ci}`}>
            <Text bold>{fg("accent", formatted)}</Text>
            {ci < columns.length - 1 && <Text>  </Text>}
          </React.Fragment>
        );
      })}
    </Box>
  );
}

/** Render một hàng dữ liệu của bảng. */
function renderBodyRow(
  row: any,
  ri: number,
  columns: any[],
  colWidths: number[],
  cellRenderer: any,
  totalWidth: number,
): React.JSX.Element {
  return (
    <Box flexDirection="row" key={`row-${ri}`} width={totalWidth}>
      {columns.map((col, ci) => {
        const rawValue = row[col.key] ?? "";
        const value = String(rawValue);
        const rendered = cellRenderer
          ? cellRenderer(ri, col.key, value)
          : formatCell(value, colWidths[ci] ?? 0, col.alignment ?? "left");
        return (
          <React.Fragment key={`cell-${ri}-${ci}`}>
            <Text>{rendered}</Text>
            {ci < columns.length - 1 && <Text>  </Text>}
          </React.Fragment>
        );
      })}
    </Box>
  );
}

export default TableComponent;
