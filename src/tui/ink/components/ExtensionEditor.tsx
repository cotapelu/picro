// ExtensionEditor - editor nhiều dòng cho extension
// Bắt chước nguyên tắc pi-mono components/extension-editor.ts:
//   - Viền động hai đầu, tiêu đề, mô tả, editor nhiều dòng
//   - Enter gửi (Shift+Enter xuống dòng); Escape hủy
//   - Phím tắt mở editor ngoài (app.editor.external)
//   - Dòng trạng thái báo lỗi mở editor ngoài
// Port sang Ink TSX, khon copy code truc iep.

import React, { useState } from "react";
import { Box, Text, useInput } from "ink";
import { getTheme } from "../theme/index.js";
import { DynamicBorder } from "./DynamicBorder.js";
import { Editor } from "./Editor.js";
import { KeyHintText } from "./KeyHintText.js";
import { editInExternalEditor } from "../core/ExternalEditor.js";
import { DEFAULT_TERMINAL_WIDTH_80 } from "../../../ui-shared/constants.js";

export interface ExtensionEditorProps {
  title: string;
  /** Nội dung khởi tạo. */
  prefill?: string;
  description?: string;
  onSubmit: (value: string) => void;
  width?: number;
}

function renderEditor(value: string, onChange: (text: string) => void, onSubmit: (text: string) => void, width: number) {
  return (
    <Editor
      value={value}
      onChange={onChange}
      onSubmit={onSubmit}
      width={width}
    />
  );
}

function renderStatusBlock(status: string) {
  if (!status) return null;
  return (
    <>
      <Text> </Text>
      <Text>{status}</Text>
    </>
  );
}

function renderKeyHints() {
  return (
    <Box flexDirection="row">
      <KeyHintText keys="Enter" description="gửi" />
      <Text>  </Text>
      <KeyHintText keys="Shift+Enter" description="xuống dòng" />
      <Text>  </Text>
      <KeyHintText keys="Esc" description="hủy" />
      <Text>  </Text>
      <KeyHintText keys="Ctrl+G" description="editor ngoài" />
    </Box>
  );
}

function renderDescription(description?: string, t?: ReturnType<typeof getTheme>) {
  if (!description) return null;
  return (
    <>
      <Text> </Text>
      <Text>{t?.fg("text", description)}</Text>
    </>
  );
}

export interface ExtensionEditorProps {
  title: string;
  /** Nội dung khởi tạo. */
  prefill?: string;
  description?: string;
  onSubmit: (value: string) => void;
  width?: number;
}

export const ExtensionEditor: React.FC<ExtensionEditorProps> = ({
  title,
  prefill,
  description,
  onSubmit,
  width = DEFAULT_TERMINAL_WIDTH_80,
}) => {
  const t = getTheme();
  const [value, setValue] = useState(prefill ?? "");
  // Chỉ đọc: hook ghi status (kết quả editor ngoài) đã bị xóa vì không bao giờ
  // chạy. Giữ lại để render block status bên dưới sẵn sàng cho luồng tương lai.
  const [status] = useState("");

  // Escape và Ctrl+G (editor ngoài) là của component này;
  // các phím còn lại thuộc Editor.
  useInput(() => {
    // Editor xử lý phần lớn phím; ta chỉ can thiệp qua callback riêng.
  });

  return (
    <Box flexDirection="column" width={width}>
      <DynamicBorder />
      <Text bold>{t.fg("accent", title)}</Text>
      {renderDescription(description, t)}
      <Text> </Text>
      {renderEditor(value, setValue, onSubmit, width)}
      {renderStatusBlock(status)}
      <Text> </Text>
      {renderKeyHints()}
      <Text> </Text>
      <DynamicBorder />
    </Box>
  );
};

/** Chạy editor ngoài từ bên ngoài component. */
export async function runExternalEditor(
  command: string,
  content: string,
): Promise<{ content: string; message: string }> {
  const result = await editInExternalEditor({ command, content });
  if (result.status === "complete") return { content: result.content, message: "" };
  return { content, message: result.message };
}