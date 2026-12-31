//! Change only the destination bytes of rendered media references. Re-serializing
//! Markdown would lose the author's formatting, labels and reference style.
use percent_encoding::percent_decode_str;
use pulldown_cmark::{Event, LinkType, Options, Parser, Tag, TagEnd};
use quick_xml::{Reader, events::Event as Xml};
use std::collections::{BTreeMap, HashMap};

type Paths = HashMap<String, String>;

fn target<'a, 'b>(url: &'a str, paths: &'b Paths) -> Option<(&'a str, &'b str)> {
    let path = url.trim().split(['?', '#']).next()?;
    if let Some(relative) = path.strip_prefix("../") {
        let key = percent_decode_str(relative).decode_utf8().ok()?;
        return Some((path, paths.get(&format!("/{key}"))?));
    }
    if !path.starts_with('/') && !path.starts_with("https://") && !path.starts_with("http://") {
        return None;
    }
    let key = percent_decode_str(path).decode_utf8().ok()?;
    Some((path, paths.get(key.as_ref())?))
}

pub(super) fn rewrite_url(url: &str, paths: &Paths) -> String {
    match target(url, paths) {
        Some((path, new)) => url.replacen(path, new, 1),
        None => url.to_owned(),
    }
}

// CommonMark resolves backslash escapes and entities before returning a
// destination. Count the original bytes, leaving the raw query and title alone.
fn source_len(mut raw: &str, path: &str) -> Option<usize> {
    let len = raw.len();
    for c in path.chars() {
        if c.is_ascii_punctuation() && raw.starts_with('\\') {
            raw = &raw[1..];
        } else if raw.starts_with('&')
            && let Some(n) = raw.bytes().take(32).position(|b| b == b';')
            && let Ok(entity) = quick_xml::escape::unescape(&raw[..=n])
            && entity.chars().eq([c])
        {
            raw = &raw[n + 1..];
            continue;
        }
        raw = raw.strip_prefix(c)?;
    }
    Some(len - raw.len())
}

/// Parse candidate URLs without treating a comma in an URL (e.g. data:)
/// as a separate destination. Descriptors have no effect on file identity.
pub(crate) fn srcset_urls(mut raw: &str) -> Vec<&str> {
    let mut urls = Vec::new();
    while !raw.is_empty() {
        raw = raw.trim_start_matches(|c: char| c.is_ascii_whitespace() || c == ',');
        let len = raw
            .find(|c: char| c.is_ascii_whitespace())
            .unwrap_or(raw.len());
        let token = &raw[..len];
        let url = token.trim_end_matches(',');
        if !url.is_empty() {
            urls.push(url);
        }
        raw = &raw[len..];
        if token == url {
            raw = raw.split_once(',').map_or("", |(_, rest)| rest);
        }
    }
    urls
}

/// GFM, as rendered by the browser, links bare web URLs in prose. Restrict
/// detection to text events outside links, image labels, raw code and fences.
pub(crate) fn bare_urls(body: &str) -> Vec<&str> {
    if !body.contains("://") {
        return vec![];
    }
    let mut urls = Vec::new();
    let mut blocked = 0usize;
    let mut raw_code = false;
    let options =
        Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH | Options::ENABLE_TASKLISTS;
    for (event, span) in Parser::new_ext(body, options).into_offset_iter() {
        match event {
            Event::Start(Tag::Image { .. } | Tag::Link { .. } | Tag::CodeBlock(_)) => blocked += 1,
            Event::End(TagEnd::Image | TagEnd::Link | TagEnd::CodeBlock) => {
                blocked = blocked.saturating_sub(1)
            }
            Event::InlineHtml(html) => {
                let tag = html.trim().to_ascii_lowercase();
                let name = tag
                    .trim_start_matches(['<', '/'])
                    .split([' ', '>', '\n', '\t'])
                    .next()
                    .unwrap_or("");
                if matches!(
                    name,
                    "a" | "code"
                        | "pre"
                        | "script"
                        | "style"
                        | "textarea"
                        | "title"
                        | "iframe"
                        | "template"
                        | "noscript"
                ) {
                    raw_code = !tag.starts_with("</");
                }
            }
            Event::Text(_) if !raw_code && blocked == 0 => {
                let text = &body[span];
                for (i, _) in text.match_indices("http") {
                    if i > 0
                        && text[..i].ends_with(|c: char| {
                            c.is_ascii_alphanumeric() || matches!(c, '_' | '/' | '.' | '@')
                        })
                    {
                        continue;
                    }
                    let tail = &text[i..];
                    if !(tail.starts_with("http://") || tail.starts_with("https://")) {
                        continue;
                    }
                    let mut label = tail
                        .split(|c: char| c.is_whitespace() || "<>\"'".contains(c))
                        .next()
                        .unwrap_or("")
                        .trim_end_matches(['.', ',', ':', ';', '!', '?']);
                    if label.ends_with(')')
                        && label.matches(')').count() > label.matches('(').count()
                    {
                        label = &label[..label.len() - 1];
                    }
                    if !label.is_empty() {
                        urls.push(label);
                    }
                }
            }
            _ => {}
        }
    }
    urls
}

struct Edits<'a> {
    body: &'a str,
    paths: &'a Paths,
    // Several links can share a reference definition, which must change once.
    changes: BTreeMap<usize, (usize, &'a str)>,
    skip: Option<Vec<u8>>,
}

impl Edits<'_> {
    fn record(&mut self, raw: &str, url: &str) {
        let Some((path, new)) = target(url, self.paths) else {
            return;
        };
        let raw = raw.trim_start();
        let Some(size) = source_len(raw, path) else {
            return;
        };
        // Both the Markdown spans and quick-xml's borrowed attribute values
        // point into body. Locating by text alone could edit an identical alt.
        let Some(start) = raw.as_ptr().addr().checked_sub(self.body.as_ptr().addr()) else {
            return;
        };
        if self.body.get(start..start + size) == Some(&raw[..size]) {
            self.changes.insert(start, (start + size, new));
        }
    }

    fn html(&mut self, html: &str) {
        let mut reader = Reader::from_str(html);
        reader.config_mut().check_end_names = false;
        reader.config_mut().allow_unmatched_ends = true;
        while let Ok(event) = reader.read_event() {
            if matches!(event, Xml::Eof) {
                break;
            }
            if let Some(name) = &self.skip {
                if matches!(event, Xml::End(tag) if tag.name().as_ref().eq_ignore_ascii_case(name))
                {
                    self.skip = None;
                }
                continue;
            }
            let open = matches!(event, Xml::Start(_));
            let (Xml::Start(tag) | Xml::Empty(tag)) = event else {
                continue;
            };
            let name = tag.name().as_ref().to_ascii_lowercase();
            let attrs: &[&[u8]] = match name.as_slice() {
                b"a" => &[b"href"],
                b"img" | b"source" => &[b"src", b"srcset"],
                b"audio" => &[b"src"],
                b"video" => &[b"src", b"poster"],
                b"code" | b"pre" | b"script" | b"style" | b"textarea" | b"title" | b"iframe"
                | b"template" | b"noscript"
                    if open =>
                {
                    self.skip = Some(name);
                    continue;
                }
                _ => continue,
            };
            for key in attrs {
                if let Some(attr) = tag
                    .html_attributes()
                    .flatten()
                    .find(|a| a.key.as_ref().eq_ignore_ascii_case(key))
                    && let Ok(raw) = std::str::from_utf8(&attr.value)
                {
                    if *key == b"srcset" {
                        for src in srcset_urls(raw) {
                            let url = quick_xml::escape::unescape(src).unwrap_or(src.into());
                            self.record(src, &url);
                        }
                    } else {
                        let url = attr.unescape_value().unwrap_or(raw.into());
                        self.record(raw, &url);
                    }
                }
            }
        }
    }
}

pub(super) fn rewrite_markdown(body: &str, paths: &Paths) -> String {
    if paths.is_empty() || !body.contains('/') {
        return body.to_owned();
    }
    let options =
        Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH | Options::ENABLE_TASKLISTS;
    let mut parser = Parser::new_ext(body, options).into_offset_iter();
    let mut edits = Edits {
        body,
        paths,
        changes: BTreeMap::new(),
        skip: None,
    };
    for url in bare_urls(body) {
        if let Some((_, new)) = target(url, paths) {
            if new.starts_with('/') {
                if let Some((_, host)) = url.split_once("://") {
                    for (i, _) in host.match_indices('/') {
                        let suffix = &host[i..];
                        if target(suffix, paths).is_some_and(|(_, dest)| dest == new) {
                            edits.record(suffix, suffix);
                            break;
                        }
                    }
                }
            } else {
                edits.record(url, url);
            }
        }
    }
    let mut inline = HashMap::new();
    let mut previous = 0;
    let mut alt_end = 0;
    while let Some((event, span)) = parser.next() {
        let cursor = if matches!(event, Event::Start(_)) {
            span.start
        } else {
            span.end
        };
        match event {
            // Nested elements in an image label become plain alt text.
            _ if span.start < alt_end
                && !matches!(event, Event::End(TagEnd::Image | TagEnd::Link)) => {}
            Event::Start(Tag::HtmlBlock) | Event::InlineHtml(_) => edits.html(&body[span]),
            _ if edits.skip.is_some() => {}
            Event::Start(
                Tag::Link {
                    link_type,
                    dest_url,
                    id,
                    ..
                }
                | Tag::Image {
                    link_type,
                    dest_url,
                    id,
                    ..
                },
            ) => {
                if body[span.clone()].starts_with("![") {
                    alt_end = span.end;
                }
                match link_type {
                    LinkType::Inline => {
                        inline.insert(span.start, dest_url);
                    }
                    LinkType::Autolink => {
                        // Keep the origin and any deployment directory in
                        // <https://host/blog/uploads/photo.png>.
                        let raw = &body[span.start + 1..span.end];
                        if let Some((_, new)) = target(&dest_url, paths)
                            && new.starts_with('/')
                            && let Some((_, host)) = raw.split_once("://")
                        {
                            for (i, _) in host
                                .split(['?', '#'])
                                .next()
                                .unwrap_or("")
                                .match_indices('/')
                            {
                                let suffix = &host[i..];
                                if target(suffix, paths).is_some_and(|(_, dest)| dest == new) {
                                    edits.record(suffix, suffix);
                                    break;
                                }
                            }
                        } else {
                            edits.record(raw, &dest_url);
                        }
                    }
                    _ => {
                        if let Some(def) = parser.reference_definitions().get(&id)
                            && let Some(raw) = reference_destination(&body[def.span.clone()])
                        {
                            edits.record(raw, &dest_url);
                        }
                    }
                }
            }
            Event::End(TagEnd::Link | TagEnd::Image) => {
                // The label may itself contain a link or an image. Only scan
                // from its last child's end, never from the start of the label.
                if let Some(url) = inline.remove(&span.start)
                    && let Some((_, rest)) = body
                        .get(previous.max(span.start)..span.end)
                        .and_then(|s| s.split_once("]("))
                {
                    edits.record(destination(rest), &url);
                }
            }
            _ => {}
        }
        previous = cursor;
    }
    let mut out = String::with_capacity(body.len());
    let mut last = 0;
    for (start, (end, new)) in edits.changes {
        if start < last {
            continue;
        }
        out.push_str(&body[last..start]);
        out.push_str(new);
        last = end;
    }
    out.push_str(&body[last..]);
    out
}

fn destination(rest: &str) -> &str {
    rest.trim_start_matches(|c: char| c.is_ascii_whitespace() || c == '>' || c == '<')
}

fn reference_destination(definition: &str) -> Option<&str> {
    let mut chars = definition.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            chars.next();
        } else if c == ']' {
            return chars.as_str().strip_prefix(':').map(destination);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mappings() -> Paths {
        Paths::from([
            ("/uploads/a.png".into(), "/uploads/new%20name.png".into()),
            ("/files/a(1).pdf".into(), "/files/new.pdf".into()),
            ("/img/封面 #.jpg".into(), "/img/photo.jpg".into()),
            (
                "https://site.test/uploads/a.png".into(),
                "https://site.test/uploads/new.png".into(),
            ),
        ])
    }

    #[test]
    fn markdown_changes_only_real_destinations() {
        let before = r#"[![/uploads/a.png](/uploads/a.png "title /uploads/a.png")](/files/a\(1\).pdf#page=2)

[doc][id] ![id][] [ID] [label][x\]: /uploads/a.png]

[id]: </img/封面 %23.jpg?x=1&amp;y=2> "中文"
[x\]: /uploads/a.png]: /uploads/a.png
[unused]: /uploads/a.png

> ![esc \](/bad)](
> /uploads/a.png?x=1#top "title")

<https://site.test/uploads/a.png>
"#;
        let after = r#"[![/uploads/a.png](/uploads/new%20name.png "title /uploads/a.png")](/files/new.pdf#page=2)

[doc][id] ![id][] [ID] [label][x\]: /uploads/a.png]

[id]: </img/photo.jpg?x=1&amp;y=2> "中文"
[x\]: /uploads/a.png]: /uploads/new%20name.png
[unused]: /uploads/a.png

> ![esc \](/bad)](
> /uploads/new%20name.png?x=1#top "title")

<https://site.test/uploads/new.png>
"#;
        assert_eq!(rewrite_markdown(before, &mappings()), after);
    }

    #[test]
    fn absolute_autolinks_keep_their_origin_with_root_relative_targets() {
        let mut links = mappings();
        links.insert(
            "https://site.test/uploads/a.png".into(),
            "/uploads/new%20name.png".into(),
        );
        let input = "<https://site.test/uploads/a.png?q=1> [img](https://site.test/uploads/a.png)";
        assert_eq!(
            rewrite_markdown(input, &links),
            "<https://site.test/uploads/new%20name.png?q=1> [img](/uploads/new%20name.png)"
        );
        links.insert(
            "https://site.test/blog/专栏/uploads/a.png".into(),
            "/uploads/new%20name.png".into(),
        );
        assert_eq!(
            rewrite_markdown(
                "<https://site.test/blog/%E4%B8%93%E6%A0%8F/uploads/a.png?q=1>",
                &links
            ),
            "<https://site.test/blog/%E4%B8%93%E6%A0%8F/uploads/new%20name.png?q=1>"
        );
    }

    #[test]
    fn html_attribute_offsets_do_not_touch_other_text() {
        let before = r#"<div>
<img alt="/uploads/a.png"
 SRC='/uploads/a.png?size=1&amp;h=2' data-src="/uploads/a.png">
<a href=/files/a(1).pdf>download</a>
<video poster="/uploads/a.png"><source src="/uploads/a.png"></video>
</div>

inline <img src="/uploads/a.png">!"#;
        let after = r#"<div>
<img alt="/uploads/a.png"
 SRC='/uploads/new%20name.png?size=1&amp;h=2' data-src="/uploads/a.png">
<a href=/files/new.pdf>download</a>
<video poster="/uploads/new%20name.png"><source src="/uploads/new%20name.png"></video>
</div>

inline <img src="/uploads/new%20name.png">!"#;
        assert_eq!(rewrite_markdown(before, &mappings()), after);
    }

    #[test]
    fn leaves_code_unrelated_links_and_prose_alone() {
        let body = r#"See /uploads/a.png and [a](/uploads/a.png.bak)
[remote](https://other.test/uploads/a.png) [remote](//other.test/uploads/a.png)

~~~markdown
[doc](/uploads/a.png)
<img src="/uploads/a.png">
~~~

<code>![](/uploads/a.png)<img src="/uploads/a.png"></code>

<!-- <img src="/uploads/a.png"> -->
<script>const example = '<img src="/uploads/a.png">'</script>"#;
        assert_eq!(rewrite_markdown(body, &mappings()), body);
        assert_eq!(
            rewrite_url(" /img/%E5%B0%81%E9%9D%A2%20%23.jpg?r=5#x ", &mappings()),
            " /img/photo.jpg?r=5#x "
        );
    }
}
