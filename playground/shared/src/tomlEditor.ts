import { type Remote, wrap } from "comlink";
import { editor, MarkerSeverity, Range } from "monaco-editor";
import type { Span } from "toml_wasm";
import type { JSONSchema } from "vscode-json-languageservice";
import type { TomlWorker } from "./toml.worker";
import Worker from "./toml.worker?worker";

// Monaco is configured once per playground. Load the worker and WASM when
// the first TOML settings model is opened.
let worker: Promise<Remote<TomlWorker>> | undefined;
let schema: JSONSchema;

export function configureToml(settingsSchema: JSONSchema) {
  schema = settingsSchema;
}

async function getWorker() {
  if (!worker) {
    const instance = new Worker();
    const client = wrap<TomlWorker>(instance);
    worker = new Promise<Remote<TomlWorker>>((resolve, reject) => {
      // A worker whose script failed to load can't reply to Comlink.
      instance.addEventListener("error", reject, { once: true });
      client.configure(schema).then(() => resolve(client), reject);
    }).catch((error) => {
      instance.terminate();
      worker = undefined;
      throw new Error(
        "Failed to load TOML support. Edit the settings to retry.",
        {
          cause: error,
        },
      );
    });
  }
  return worker;
}

function toRange(model: editor.ITextModel, { start, end }: Span) {
  return Range.fromPositions(
    model.getPositionAt(start),
    model.getPositionAt(end),
  );
}

export function watchToml(
  model: editor.ITextModel,
  onError: (error: string | null) => void,
) {
  let disposed = false;
  const isCurrent = (version: number) =>
    !disposed && !model.isDisposed() && model.getVersionId() === version;

  const validate = async () => {
    const version = model.getVersionId();
    try {
      const service = await getWorker();
      if (!isCurrent(version)) return;
      const diagnostics = await service.validate(model.getValue());
      if (!isCurrent(version)) return;
      const markers = diagnostics.map(({ message, range, warning }) => ({
        ...(range ? toRange(model, range) : model.getFullModelRange()),
        severity: warning ? MarkerSeverity.Warning : MarkerSeverity.Error,
        message,
      }));
      editor.setModelMarkers(model, "toml", markers);
      onError(null);
    } catch (error) {
      if (!isCurrent(version)) return;
      editor.setModelMarkers(model, "toml", []);
      onError(String(error));
    }
  };

  // Validate once on open and then after a pause in typing.
  void validate();
  let timer: ReturnType<typeof setTimeout>;
  const changed = model.onDidChangeContent(() => {
    clearTimeout(timer);
    timer = setTimeout(validate, 100);
  });
  return () => {
    disposed = true;
    clearTimeout(timer);
    changed.dispose();
    if (!model.isDisposed()) editor.setModelMarkers(model, "toml", []);
  };
}
