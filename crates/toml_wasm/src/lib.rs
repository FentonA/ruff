//! Parse TOML for the playground's JSON language service.
//!
//! The editor needs a partial document even while a setting is incomplete.
//! Keep the source ranges of keys and values so schema errors point into the
//! original TOML, including when tables are reordered or keys are dotted.

use std::ops::Range;

use serde::Serialize;
use toml::de::{DeTable, DeValue};
use wasm_bindgen::prelude::*;

mod completion;

// wasm-bindgen only sees a JsValue. `unchecked_return_type` names the type in
// the generated TypeScript declarations without checking the serialized shape.
#[wasm_bindgen(typescript_custom_section)]
const TYPES: &str = r#"
export interface Span {
    start: number;
    end: number;
}

export interface TomlDiagnostic {
    message: string;
    range: Span | undefined;
}

export interface ParsedToml {
    json: string;
    spans: [number, Span][];
    errors: TomlDiagnostic[];
}

export interface CompletionContext {
    jsonPrefix: string;
    existing: string[];
    kind: "key" | "value" | "table" | "arrayTable";
    range: Span;
    suffix: string;
}
"#;

/// Return the JSON context up to the cursor and the TOML token to replace.
#[wasm_bindgen(js_name = completionContext, unchecked_return_type = "CompletionContext | undefined")]
pub fn completion_context(text: &str, offset: usize) -> Result<JsValue, JsError> {
    let context = completion::context(text, offset);
    Ok(serde_wasm_bindgen::to_value(&context)?)
}

/// Project the recoverable TOML tree onto JSON, preserving UTF-16 source spans.
#[wasm_bindgen(unchecked_return_type = "ParsedToml")]
pub fn parse(source: &str) -> Result<JsValue, JsError> {
    Ok(serde_wasm_bindgen::to_value(&Document::parse(source)?)?)
}

#[derive(Default, Serialize)]
struct Document {
    json: String,
    /// JSON token starts paired with their original TOML spans, in JSON order.
    /// Both use UTF-16 code units when returned to Monaco.
    spans: Vec<(usize, Range<usize>)>,
    errors: Vec<TomlDiagnostic>,
}

#[derive(Serialize)]
struct TomlDiagnostic {
    message: String,
    range: Option<Range<usize>>,
}

impl Document {
    /// Parse the TOML once, retaining the partial tree even if there are errors.
    /// Write JSON and record each token's source span as we emit it so the
    /// editor can map schema diagnostics and hovers back to the TOML.
    fn parse(source: &str) -> serde_json::Result<Self> {
        let (root, errors) = DeTable::parse_recoverable(source);
        let mut doc = Self {
            errors: errors
                .into_iter()
                .map(|error| TomlDiagnostic {
                    message: error.message().to_owned(),
                    range: error.span(),
                })
                .collect(),
            ..Self::default()
        };
        doc.write_table(root.get_ref())?;

        // The parser reports byte offsets. Convert only after both texts are
        // complete so a non-ASCII string doesn't require rescanning each prefix.
        if !source.is_ascii() || !doc.json.is_ascii() {
            let toml_offsets = Offsets::new(source);
            let json_offsets = Offsets::new(&doc.json);
            for (offset, span) in &mut doc.spans {
                *offset = json_offsets.get(*offset);
                *span = toml_offsets.range(span.clone());
            }
            for error in &mut doc.errors {
                if let Some(range) = &mut error.range {
                    *range = toml_offsets.range(range.clone());
                }
            }
        }
        Ok(doc)
    }

    fn write_table(&mut self, table: &DeTable<'_>) -> serde_json::Result<()> {
        self.json.push('{');
        for (index, (key, value)) in table.iter().enumerate() {
            if index > 0 {
                self.json.push(',');
            }
            self.spans.push((self.json.len(), key.span()));
            self.json.push_str(&serde_json::to_string(key.get_ref())?);
            self.json.push(':');
            self.write_value(value)?;
        }
        self.json.push('}');
        Ok(())
    }

    fn write_value(&mut self, value: &toml::Spanned<DeValue<'_>>) -> serde_json::Result<()> {
        self.spans.push((self.json.len(), value.span()));
        match value.get_ref() {
            DeValue::Table(table) => self.write_table(table)?,
            DeValue::Array(array) => {
                self.json.push('[');
                for (index, item) in array.iter().enumerate() {
                    if index > 0 {
                        self.json.push(',');
                    }
                    self.write_value(item)?;
                }
                self.json.push(']');
            }
            DeValue::String(s) => self.json.push_str(&serde_json::to_string(s)?),
            DeValue::Boolean(b) => self.json.push_str(if *b { "true" } else { "false" }),
            DeValue::Integer(i) => match i64::from_str_radix(i.as_str(), i.radix()) {
                Ok(n) => self.json.push_str(&n.to_string()),
                Err(_) => self.unsupported(value.span(), "integer out of range"),
            },
            DeValue::Float(f) => match f.as_str().parse::<f64>() {
                Ok(n) if n.is_finite() => self.json.push_str(&serde_json::to_string(&n)?),
                _ => self.unsupported(value.span(), "expected a finite number"),
            },
            DeValue::Datetime(_) => {
                self.unsupported(
                    value.span(),
                    "date and time values must be quoted in settings",
                );
            }
        }
        Ok(())
    }

    // JSON has no equivalent for these TOML values. An unmarked null would
    // silently pass validation for every optional setting in the schema.
    fn unsupported(&mut self, range: Range<usize>, message: &str) {
        self.json.push_str("null");
        self.errors.push(TomlDiagnostic {
            range: Some(range),
            message: message.to_owned(),
        });
    }
}

/// UTF-16 offsets at character boundaries, with no allocation for ASCII files.
struct Offsets(Vec<usize>);

impl Offsets {
    fn new(text: &str) -> Self {
        let mut offsets = Vec::new();
        if !text.is_ascii() {
            let mut units = 0;
            for ch in text.chars() {
                offsets.resize(offsets.len() + ch.len_utf8(), units);
                units += ch.len_utf16();
            }
            offsets.push(units);
        }
        Self(offsets)
    }

    fn get(&self, byte: usize) -> usize {
        self.0.get(byte).copied().unwrap_or(byte)
    }

    fn range(&self, bytes: Range<usize>) -> Range<usize> {
        self.get(bytes.start)..self.get(bytes.end)
    }
}

#[cfg(test)]
mod tests {
    use super::Document;

    #[test]
    fn recover_incomplete_assignment() -> serde_json::Result<()> {
        let prefix = "[environment]\npython-version =";
        let doc = Document::parse(&format!("{prefix}\n[rules]\nall = 'warn'"))?;
        assert_eq!(doc.errors.len(), 1);
        assert_eq!(doc.errors[0].range, Some(prefix.len()..prefix.len()));
        let json: serde_json::Value = serde_json::from_str(&doc.json)?;
        assert_eq!(json["rules"]["all"], "warn");
        Ok(())
    }

    #[test]
    fn utf16_spans_after_non_ascii_text() -> serde_json::Result<()> {
        let prefix = "# 🐍\r\nitems = ['📦', ";
        let doc = Document::parse(&format!("{prefix}false]"))?;
        assert!(doc.errors.is_empty());
        assert_eq!(doc.json, r#"{"items":["📦",false]}"#);

        let toml_start = prefix.encode_utf16().count();
        let json_start = r#"{"items":["📦","#.encode_utf16().count();
        assert_eq!(
            doc.spans.last(),
            Some(&(json_start, toml_start..toml_start + "false".len()))
        );
        Ok(())
    }
}
