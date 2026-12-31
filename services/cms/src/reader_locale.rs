use crate::site::field;
use serde_json::Value;

pub(super) struct Identity<'a> {
    pub lang: &'static str,
    pub title: &'a str,
    pub description: &'a str,
    pub author: &'a str,
    translated: Option<&'a Value>,
}

impl<'a> Identity<'a> {
    /// Paired posts keep their content language independently of the UI.
    pub fn new(settings: &'a Value, slug: Option<&str>) -> Self {
        let config = &settings["i18n"];
        let english = config["enabled"] == true
            && slug
                .and_then(|key| {
                    config["posts"].as_array()?.iter().find_map(|pair| {
                        if pair["en"] == key {
                            Some(true)
                        } else if pair["zh"] == key {
                            Some(false)
                        } else {
                            None
                        }
                    })
                })
                .unwrap_or(config["defaultLanguage"] == "en");
        let translated = english.then_some(&config["en"]);
        let pick = |key: &str| {
            translated
                .map(|values| field(values, key).trim())
                .filter(|s| !s.is_empty())
        };
        Self {
            lang: if english { "en" } else { "zh-CN" },
            title: pick("siteTitle").unwrap_or_else(|| field(settings, "siteTitle")),
            description: pick("siteDescription")
                .unwrap_or_else(|| field(settings, "siteDescription")),
            author: pick("author").unwrap_or_else(|| field(&settings["author"], "name")),
            translated,
        }
    }

    pub fn text<'b>(&self, zh: &'b str, en: &'b str) -> &'b str {
        if self.lang == "en" { en } else { zh }
    }

    pub fn category(&self, item: &Value) -> String {
        let name = field(item, "name");
        let id = field(item, "id");
        self.translated
            .and_then(|en| en["categories"].as_array())
            .and_then(|items| items.iter().find(|t| t["id"] == item["id"]))
            .map(|value| field(value, "label").trim())
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| {
                if self.lang == "en" && name == format!("未分类（{id}）") {
                    format!("Uncategorized ({id})")
                } else {
                    name.to_owned()
                }
            })
    }
}

pub(super) fn effective_modified(meta: &Value) -> Option<&str> {
    let published = meta["publishedAt"].as_str()?;
    let updated = meta["updatedAt"].as_str().filter(|value| {
        matches!((chrono::DateTime::parse_from_rfc3339(value),
            chrono::DateTime::parse_from_rfc3339(published)), (Ok(a), Ok(b)) if a > b)
    });
    Some(updated.unwrap_or(published))
}
