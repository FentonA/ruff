use crate::TestServerBuilder;
use crate::notebook::NotebookBuilder;
use insta::assert_json_snapshot;
use lsp_types::{
    Position, Range, RenameParams, RenameRequest, TextDocumentIdentifier,
    TextDocumentPositionParams, TextEdit, WorkDoneProgressParams,
};
use ruff_db::system::SystemPath;

#[test]
fn text_document() -> anyhow::Result<()> {
    let mut server = TestServerBuilder::new()?
        .with_file("foo.py", "")?
        .with_workspace(SystemPath::new(""), None)?
        .build()
        .wait_until_workspaces_are_initialized();

    server.open_text_document(
        "foo.py",
        r#"def test(): ...

test()
"#,
        1,
    );

    let edits = server
        .rename(
            &server.file_uri("foo.py"),
            lsp_types::Position {
                line: 0,
                character: 5,
            },
            "new_name",
        )
        .expect("Can rename `test` function");

    assert_json_snapshot!(edits);

    Ok(())
}

#[test]
fn notebook() -> anyhow::Result<()> {
    let mut server = TestServerBuilder::new()?
        .with_file("test.ipynb", "")?
        .build()
        .wait_until_workspaces_are_initialized();

    let mut builder = NotebookBuilder::virtual_file("test.ipynb");
    builder.add_python_cell(
        r#"from typing import Literal

type Style = Literal["italic", "bold", "underline"]"#,
    );

    let cell2 = builder.add_python_cell(
        r#"def with_style(line: str, word, style: Style) -> str:
    if style == "italic":
        return line.replace(word, f"*{word}*")
    elif style == "bold":
        return line.replace(word, f"__{word}__")

    position = line.find(word)
    output = line + "\n"
    output += " " * position
    output += "-" * len(word)
"#,
    );

    builder.open(&mut server);

    let edits = server
        .rename(
            &cell2,
            lsp_types::Position {
                line: 0,
                character: 16,
            },
            "text",
        )
        .expect("Can rename `line` parameter");

    assert_json_snapshot!(edits);

    server.collect_publish_diagnostic_notifications(2);
    Ok(())
}

#[test]
fn folderless_rename_edits_open_files_and_rejects_imported_declarations() -> anyhow::Result<()> {
    let definition = "def greet(): ...";
    let caller = r#"# /// script
# requires-python = ">=3.13,<3.14"
# tool.ty.environment.extra-paths = ["."]
# ///
from defs import greet"#;
    let mut server = TestServerBuilder::new()?
        .with_env_var("TY_UV", "false")
        .with_files([
            (
                "ty.toml",
                "[environment]\nroot = ['.']\npython-version = '3.11'",
            ),
            ("defs.py", definition),
            ("open.py", ""),
            ("closed.py", "from defs import greet"),
        ])?
        .build()
        .wait_until_workspaces_are_initialized();
    server.open_text_document("defs.py", definition, 1);
    server.open_text_document("open.py", caller, 1);

    let definition = server.file_uri("defs.py");
    let caller = server.file_uri("open.py");
    let edits = server
        .rename(&definition, Position::new(0, 5), "hello")
        .expect("Can rename the declaration")
        .and_then(|edit| edit.changes)
        .expect("Expected edits to the definition and open caller");
    assert_eq!(edits.len(), 2);
    for (file, line, column) in [(definition, 0, 4), (caller.clone(), 4, 17)] {
        let range = Range::new(Position::new(line, column), Position::new(line, column + 5));
        assert_eq!(edits[&file], [TextEdit::new(range, "hello".to_string())]);
    }

    let import = Position::new(4, 18);
    assert!(server.rename(&caller, import, "hello").is_err());
    let direct_rename = server.send_request_await::<RenameRequest>(RenameParams {
        text_document_position_params: TextDocumentPositionParams::new(
            TextDocumentIdentifier::new(caller),
            import,
        ),
        new_name: "hello".to_string(),
        work_done_progress_params: WorkDoneProgressParams::default(),
    });
    assert!(direct_rename.is_none());
    Ok(())
}

#[test]
fn folderless_rename_skips_calls_that_can_resolve_to_an_unrelated_method() -> anyhow::Result<()> {
    let defs = "class A:
    def run(self): ...";
    let caller = "from defs import A

class B:
    def run(self): ...

def call(either: A | B, only_a: A):
    either.run()
    only_a.run()";
    let mut server = TestServerBuilder::new()?
        .with_files([("defs.py", defs), ("caller.py", caller)])?
        .build()
        .wait_until_workspaces_are_initialized();
    server.open_text_document("defs.py", defs, 1);
    server.open_text_document("caller.py", caller, 1);

    let edits = server
        .rename(&server.file_uri("defs.py"), Position::new(1, 9), "start")
        .expect("Can rename A.run")
        .and_then(|edit| edit.changes)
        .expect("Expected edits for A.run");
    let caller_edits = &edits[&server.file_uri("caller.py")];
    assert_eq!(caller_edits.len(), 1);
    assert_eq!(caller_edits[0].range.start, Position::new(7, 11));
    Ok(())
}
