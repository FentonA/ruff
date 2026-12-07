import lzstring from "lz-string";
import { fetchPlayground, savePlayground, type Playground } from "./api";

export type Settings = { [K: string]: any };

/**
 * Stringify a settings object to JSON.
 */
export function stringify(settings: Settings): string {
  return JSON.stringify(
    settings,
    (k, v) => {
      if (v instanceof Map) {
        return Object.fromEntries(v.entries());
      } else {
        return v;
      }
    },
    2,
  );
}

/** Save the configuration and return a shareable URL. */
async function shareUrl(playground: Playground): Promise<string> {
  const id = await savePlayground(playground);
  return `${window.location.origin}/${encodeURIComponent(id)}`;
}

export async function persist(playground: Playground): Promise<void> {
  const url = await shareUrl(playground);
  await navigator.clipboard.writeText(url);
}

export async function copyAsMarkdownLink(
  playground: Playground,
): Promise<void> {
  const url = await shareUrl(playground);
  await navigator.clipboard.writeText(`[Playground](${url})`);
}

export async function copyAsMarkdown(playground: Playground): Promise<void> {
  const url = await shareUrl(playground);
  await navigator.clipboard.writeText(
    `\`\`\`py
${playground.pythonSource}
\`\`\`

\`\`\`${playground.settingsFormat}
${playground.settingsSource}
\`\`\`

[Playground](${url})
`,
  );
}

/** Restore the configuration from a URL or local storage. */
export async function restore(): Promise<Playground | null> {
  // Legacy URLs, stored as encoded strings in the hash, like:
  //     https://play.ruff.rs/#eyJzZXR0aW5nc1NvdXJjZ...
  const hash = window.location.hash.slice(1);
  if (hash) {
    const value = lzstring.decompressFromEncodedURIComponent(hash)!;
    const [settingsSource, pythonSource] = value.split("$$$");
    return {
      settingsSource: settingsSource.replaceAll("$$$$$$", "$$$"),
      pythonSource,
      settingsFormat: "json",
    };
  }

  // URLs stored in the database, like:
  //     https://play.ruff.rs/1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed
  const id = window.location.pathname.slice(1);
  const saved = id ? await fetchPlayground(id) : restoreLocal();

  // Ruff and ty share a storage API. Only keep the files Ruff displays.
  if (
    typeof saved?.pythonSource !== "string" ||
    typeof saved.settingsSource !== "string"
  ) {
    return null;
  }
  return {
    pythonSource: saved.pythonSource,
    settingsSource: saved.settingsSource,
    // Older playgrounds contain JSON and omit the format.
    settingsFormat: saved.settingsFormat === "toml" ? "toml" : "json",
  };
}

function restoreLocal(): Record<string, unknown> | null {
  const source = localStorage.getItem("source");
  if (source == null) return null;

  const saved = JSON.parse(source);
  // Older versions stored a tuple of JSON settings and Python source.
  if (Array.isArray(saved)) {
    const [settingsSource, pythonSource] = saved;
    return { settingsSource, pythonSource };
  }
  return saved;
}

export function persistLocal(playground: Playground) {
  // Leave room for other data in local storage. JS strings use UTF-16.
  if (
    playground.settingsSource.length + playground.pythonSource.length >
    500_000
  ) {
    return;
  }

  localStorage.setItem("source", JSON.stringify(playground));
}
