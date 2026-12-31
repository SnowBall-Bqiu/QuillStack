use crate::site::normal;
use pulldown_cmark::{Options, Parser, html};
use quick_xml::{Reader, events::Event};
use unicode_normalization::UnicodeNormalization;

// Match scripts/generate-search.ts: keep link text and inline code, never
// index image destinations, code blocks or embedded documents.
pub(super) fn text(source: &str) -> String {
    let mut rendered = String::new();
    html::push_html(
        &mut rendered,
        Parser::new_ext(
            source,
            Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH | Options::ENABLE_TASKLISTS,
        ),
    );
    let mut reader = Reader::from_str(&rendered);
    reader.config_mut().check_end_names = false;
    reader.config_mut().allow_unmatched_ends = true;
    let mut out = String::new();
    let mut hidden: Option<Vec<u8>> = None;
    while let Ok(event) = reader.read_event() {
        if matches!(event, Event::Eof) {
            break;
        }
        if let Some(hidden_tag) = hidden.as_deref() {
            if matches!(event,Event::End(end) if end.name().as_ref().eq_ignore_ascii_case(hidden_tag))
            {
                hidden = None;
            }
            continue;
        }
        let tag = match event {
            Event::Text(text) => {
                out.push_str(&String::from_utf8_lossy(text.as_ref()));
                continue;
            }
            Event::GeneralRef(entity) => {
                let raw = format!("&{};", String::from_utf8_lossy(entity.as_ref()));
                out.push_str(&quick_xml::escape::unescape(&raw).unwrap_or(raw.as_str().into()));
                continue;
            }
            Event::Start(tag) => {
                let name = tag.name().as_ref().to_ascii_lowercase();
                if matches!(
                    name.as_slice(),
                    b"script" | b"iframe" | b"style" | b"pre" | b"template" | b"noscript"
                ) {
                    hidden = Some(name);
                    out.push(' ');
                    continue;
                }
                name
            }
            Event::Empty(tag) => tag.name().as_ref().to_ascii_lowercase(),
            Event::End(tag) => tag.name().as_ref().to_ascii_lowercase(),
            _ => {
                out.push(' ');
                continue;
            }
        };
        if !matches!(
            tag.as_slice(),
            b"strong" | b"em" | b"del" | b"code" | b"a" | b"span" | b"b" | b"i"
        ) {
            out.push(' ');
        }
    }
    out.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .nfc()
        .collect()
}

// Match by folded text but retain the author's original casing in the snippet.
pub(super) fn snippet(content: &str, excerpt: &str, term: &str) -> String {
    if normal(excerpt).contains(term) {
        return excerpt.into();
    }
    let folded = content.to_lowercase();
    let Some(pos) = folded.find(term) else {
        return excerpt.into();
    };
    let index = folded[..pos].chars().count();
    let start = index.saturating_sub(72);
    let mut chars = content.chars().skip(start);
    let mut result = if start > 0 {
        "…".to_string()
    } else {
        String::new()
    };
    result.extend(
        chars
            .by_ref()
            .take(index - start + term.chars().count() + 72),
    );
    if chars.next().is_some() {
        result.push('…');
    }
    result
}

#[test]
fn visible_text_preserves_inline_code_but_skips_images_and_blocks() {
    let source = "测试 **可见** [文字](https://hidden.org/) `API` ![alt](/api.png)\n\n~~~js\nsecret();\n~~~\n\n<script>hidden</script>\n\n最终";
    assert_eq!(text(source), "测试 可见 文字 API 最终");
    let content = format!("{}API{}", "甲".repeat(85), "好".repeat(85));
    assert_eq!(
        snippet(&content, "h", "api"),
        format!("…{}API{}…", "甲".repeat(72), "好".repeat(72))
    );
    assert_eq!(snippet("test", "TEST is here", "test"), "TEST is here");
}

#[test]
fn shared_search_fixture() {
    let cases: Vec<(String, String)> =
        serde_json::from_str(include_str!("../../../src/lib/search-cases.json")).unwrap();
    for (source, expected) in cases {
        assert_eq!(text(&source), expected, "{source}");
    }
}
