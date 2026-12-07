import { editor, Uri } from "monaco-editor";
import { loader } from "@monaco-editor/react";
import { useRef, useState } from "react";
import { default as initRuff, LogLevel, Workspace } from "ruff_wasm";
import { Header, useTheme, setupMonaco, downloadZip } from "shared";
import { DEFAULT_PYTHON_SOURCE } from "../constants";
import ruffSchema from "../../../../ruff.schema.json";
import type { Playground } from "./api";
import Editor from "./Editor";
import {
  copyAsMarkdown,
  copyAsMarkdownLink,
  persist,
  persistLocal,
  restore,
  stringify,
} from "./settings";

function defaultPlayground(): Playground {
  return {
    pythonSource: DEFAULT_PYTHON_SOURCE,
    settingsSource: stringify(Workspace.defaultSettings()),
    settingsFormat: "json",
  };
}

// Apply Reset as a single undoable edit to each open model.
function resetModel(path: string, text: string) {
  const model = editor.getModel(Uri.parse(path));
  if (!model || model.getValue() === text) return;
  model.pushStackElement();
  model.pushEditOperations(
    null,
    [{ range: model.getFullModelRange(), text }],
    () => null,
  );
  model.pushStackElement();
}

export default function Chrome() {
  const initPromise = useRef<null | Promise<void>>(null);
  const [source, setSource] = useState<Playground | null>(null);
  const [revision, setRevision] = useState(0);
  const [theme, setTheme] = useTheme();

  if (initPromise.current == null) {
    initPromise.current = startPlayground()
      .then(setSource)
      .catch((error) => {
        // oxlint-disable-next-line no-console
        console.error("Failed to initialize playground.", error);
      });
  }

  function handleChange(source: Playground) {
    setSource(source);
    setRevision((revision) => revision + 1);
    persistLocal(source);
  }

  function handleReset() {
    const defaults = defaultPlayground();
    resetModel("main.py", defaults.pythonSource);
    resetModel("ruff.json", defaults.settingsSource);
    handleChange(defaults);
  }

  async function handleDownload() {
    if (!source) return;
    const { pythonSource, settingsSource, settingsFormat } = source;
    const settingsFile = settingsFormat === "toml" ? "ruff.toml" : "ruff.json";
    await downloadZip(
      { "main.py": pythonSource, [settingsFile]: settingsSource },
      "ruff-playground",
    );
  }

  return (
    <main className="flex flex-col h-full bg-white dark:bg-ayu-background-dark">
      <Header
        theme={theme}
        tool="ruff"
        version={source && `v${Workspace.version()}`}
        onChangeTheme={setTheme}
        edit={revision}
        onShare={async () => {
          if (source) await persist(source);
        }}
        onCopyMarkdownLink={async () => {
          if (source) await copyAsMarkdownLink(source);
        }}
        onCopyMarkdown={async () => {
          if (source) await copyAsMarkdown(source);
        }}
        onDownload={handleDownload}
        onReset={source ? handleReset : undefined}
      />

      <div className="flex grow">
        {source != null && (
          <Editor theme={theme} source={source} onChange={handleChange} />
        )}
      </div>
    </main>
  );
}

// Run once during startup. Initializes monaco, loads the wasm file, and restores the previous editor state.
async function startPlayground(): Promise<Playground> {
  const ruff = await initRuff();
  ruff.initLogging(import.meta.env.DEV ? LogLevel.Debug : LogLevel.Info);

  const monaco = await loader.init();
  setupMonaco(monaco, {
    uri: "https://raw.githubusercontent.com/astral-sh/ruff/main/ruff.schema.json",
    fileMatch: ["ruff.json"],
    schema: ruffSchema,
  });

  return (await restore()) ?? defaultPlayground();
}
