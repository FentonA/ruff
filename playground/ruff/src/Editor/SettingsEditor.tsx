import MonacoEditor from "@monaco-editor/react";
import type { editor } from "monaco-editor";
import { useState } from "react";
import { ErrorMessage, type Theme, useTomlEditor } from "shared";
import type { SettingsFormat } from "./api";

export default function SettingsEditor({
  visible,
  source,
  format,
  theme,
  onChange,
}: {
  visible: boolean;
  source: string;
  format: SettingsFormat;
  theme: Theme;
  onChange: (source: string) => void;
}) {
  const [model, setModel] = useState<editor.ITextModel | null>(null);
  const error = useTomlEditor(visible && format === "toml" ? model : null);

  return (
    <>
      {error && <ErrorMessage>{error}</ErrorMessage>}
      <MonacoEditor
        options={{
          readOnly: false,
          minimap: { enabled: false },
          fontSize: 14,
          roundedSelection: false,
          scrollBeyondLastLine: false,
          contextmenu: true,
        }}
        onMount={(editor) => setModel(editor.getModel())}
        wrapperProps={visible ? {} : { style: { display: "none" } }}
        language={format}
        path={`ruff.${format}`}
        defaultValue={source}
        theme={theme === "light" ? "Ayu-Light" : "Ayu-Dark"}
        onChange={(value) => onChange(value ?? "")}
      />
    </>
  );
}
