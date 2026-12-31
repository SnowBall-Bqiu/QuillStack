use crate::{public::segment, site::field};
use percent_encoding::percent_decode_str;
use serde_json::Value;

// Only edit known navigation targets. A label, image, query string, external
// domain or Markdown example containing the same text is not a category link.
pub(super) fn rewrite(settings: &mut Value, kind: &str, before: &str, after: &str) -> bool {
    let site = field(&settings["seo"], "siteUrl")
        .trim_end_matches('/')
        .to_owned();
    let route = if kind == "category" {
        "category"
    } else {
        "tags"
    };
    let mut changed = false;
    if kind == "category"
        && let Some(entries) = settings
            .pointer_mut("/i18n/en/categories")
            .and_then(Value::as_array_mut)
    {
        // Merging categories must keep the chosen destination's translation.
        let mut has_target = after.is_empty() || entries.iter().any(|entry| entry["id"] == after);
        entries.retain_mut(|entry| {
            if entry["id"] != before {
                return true;
            }
            changed = true;
            if has_target {
                return false;
            }
            entry["id"] = Value::String(after.to_owned());
            has_target = true;
            true
        });
    }
    for key in ["navigation", "footer"] {
        if let Some(block) = settings.get_mut(key) {
            visit(block, &mut |href| {
                if let Some(next) = replacement(href, &site, route, before, after) {
                    *href = next;
                    changed = true;
                }
            });
        }
    }
    changed
}

fn visit(value: &mut Value, update: &mut impl FnMut(&mut String)) {
    match value {
        Value::Array(items) => {
            for item in items {
                visit(item, update);
            }
        }
        Value::Object(obj) => {
            for key in ["href", "brandHref", "rssHref"] {
                if let Some(Value::String(link)) = obj.get_mut(key) {
                    update(link);
                }
            }
            for key in [
                "items",
                "socialLinks",
                "linkSections",
                "legalLinks",
                "links",
            ] {
                if let Some(child) = obj.get_mut(key) {
                    visit(child, update);
                }
            }
        }
        _ => {}
    }
}

fn replacement(href: &str, site: &str, route: &str, before: &str, after: &str) -> Option<String> {
    let (path, suffix) = href.split_at(href.find(['?', '#']).unwrap_or(href.len()));
    let local = path
        .strip_prefix(site)
        .filter(|s| s.starts_with('/'))
        .unwrap_or(path);
    let relative = local
        .strip_prefix('/')
        .or_else(|| local.strip_prefix("./"))
        .unwrap_or(local);
    let slug = relative.strip_prefix(route)?.strip_prefix('/')?;
    let (id, rest) = slug.split_at(slug.find('/').unwrap_or(slug.len()));
    if percent_decode_str(id).decode_utf8().ok()? != before {
        return None;
    }
    let prefix = &path[..path.len() - slug.len() - 1];
    if after.is_empty() {
        return Some(format!("{prefix}{suffix}"));
    }
    Some(format!("{prefix}/{}{rest}{suffix}", segment(after)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn rewrite_only_local_taxonomy_links() {
        let mut settings = json!({
            "seo":{"siteUrl":"https://example.org/"},
            "navigation":[{"items":[{"items":[{"href":"/category/%E9%9B%AA/page/2?x=1#p"}]}]}],
            "footer":{
                "brandHref":"https://example.org/category/雪/",
                "socialLinks":[{"href":"https://example.org.evil.test/category/雪"}],
                "legalLinks":[{"href":"/category/雪原"}],
                "linkSections":[{"links":[{"href":"./category/雪"}]}]
            }
        });
        assert!(rewrite(&mut settings, "category", "雪", "blog"));
        let href = &settings["navigation"][0]["items"][0]["items"][0]["href"];
        assert_eq!(href, "/category/blog/page/2?x=1#p");
        assert_eq!(
            settings["footer"]["brandHref"],
            "https://example.org/category/blog/"
        );
        assert_eq!(
            settings["footer"]["socialLinks"][0]["href"],
            "https://example.org.evil.test/category/雪"
        );
        assert_eq!(
            settings["footer"]["legalLinks"][0]["href"],
            "/category/雪原"
        );
        assert_eq!(
            settings["footer"]["linkSections"][0]["links"][0]["href"],
            "./category/blog"
        );
        assert!(rewrite(&mut settings, "category", "blog", ""));
        assert_eq!(
            settings["navigation"][0]["items"][0]["items"][0]["href"],
            "/category?x=1#p"
        );
    }
}
