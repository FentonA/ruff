import type { editor } from "monaco-editor";
import { useEffect, useState } from "react";
import { watchToml } from "./tomlEditor";

// Both playgrounds create settings models before the user opens them.
// Only request validation while the settings editor is visible.
export function useTomlEditor(model: editor.ITextModel | null) {
  const [failure, setFailure] = useState<{
    model: editor.ITextModel;
    error: string;
  } | null>(null);

  useEffect(() => {
    if (!model) return;
    return watchToml(model, (error) => {
      setFailure(error ? { model, error } : null);
    });
  }, [model]);

  return failure?.model === model ? failure.error : null;
}
