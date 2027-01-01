//! On-demand, local Open Graph cards with a bounded in-memory JPEG cache.
//! Route handlers always check the current publication state before coming here.
use super::Identity;
use crate::{
    app::{App, Result},
    db,
    site::field,
};
use ab_glyph::{Font, FontArc, ScaleFont, point};
use axum::body::Bytes;
use hashlink::LinkedHashMap;
use jpeg_encoder::{ColorType, Encoder};
use serde_json::Value;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tokio::sync::{Semaphore, watch};

const WIDTH: usize = 1200;
const HEIGHT: usize = 630;
type Rgb = [u8; 3];

#[derive(Clone, Hash, PartialEq, Eq)]
struct Card {
    label: String,
    title: String,
    description: String,
    footer: String,
    colors: [Rgb; 6],
}

fn color(value: &str) -> Option<Rgb> {
    let hex = value.trim().strip_prefix('#')?;
    if !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let n = u32::from_str_radix(hex, 16).ok()?;
    match hex.len() {
        3 => Some([
            (n >> 8) as u8 * 17,
            ((n >> 4) & 15) as u8 * 17,
            (n & 15) as u8 * 17,
        ]),
        6 => Some([(n >> 16) as u8, (n >> 8) as u8, n as u8]),
        _ => None,
    }
}

fn text(raw: &str) -> String {
    let limited: String = raw.chars().take(256).collect();
    limited.split_whitespace().collect::<Vec<_>>().join(" ")
}

impl Card {
    fn new(settings: &Value, meta: &Value, article: bool) -> Self {
        let identity = Identity::new(settings, article.then(|| field(meta, "slug")));
        let style = &settings["ogImage"];
        let category = settings["categories"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|entry| !entry["id"].is_null() && entry["id"] == meta["categoryId"]);
        let name = category.map(|c| identity.category(c)).unwrap_or_default();
        let accent = category
            .and_then(|c| color(field(c, "color")))
            .or_else(|| color(field(style, "primaryColor")))
            .unwrap_or([59, 130, 246]);
        let slogan = field(style, "slogan");
        let date = field(meta, "publishedAt").get(..10).unwrap_or("");
        let title = field(meta, "title");
        let excerpt = field(meta, "excerpt");
        let site = title.is_empty();
        let footer = [identity.author, &name, date, if site { "" } else { slogan }]
            .into_iter()
            .filter(|s| !s.trim().is_empty())
            .collect::<Vec<_>>()
            .join("   ·   ");
        Self {
            label: text(if site && !slogan.is_empty() {
                slogan
            } else {
                identity.title
            }),
            title: text(if site { identity.title } else { title }),
            description: text(if excerpt.is_empty() {
                identity.description
            } else {
                excerpt
            }),
            footer: text(&footer),
            colors: [
                accent,
                color(field(style, "backgroundColor")).unwrap_or([15, 23, 42]),
                color(field(style, "gradientEndColor")).unwrap_or([30, 41, 59]),
                color(field(style, "textColor")).unwrap_or([248, 250, 252]),
                color(field(style, "secondaryTextColor")).unwrap_or([148, 163, 184]),
                color(field(style, "tertiaryTextColor")).unwrap_or([100, 116, 139]),
            ],
        }
    }
}

fn limit(settings: &Value) -> usize {
    let seo = &settings["seo"];
    seo["ogImageCacheLimit"]
        .as_f64()
        .or_else(|| seo["ogImageGenerationLimit"].as_f64())
        .unwrap_or(10.0) as usize
}

#[derive(Default)]
struct Entries {
    // Parsing the entire YAML theme on each hit costs more than looking up
    // its revision. Never reuse a snapshot after a local or remote edit.
    settings: Option<(String, Arc<Value>)>,
    max: usize,
    // Key by the exact, bounded rendering inputs. A new title or theme can't
    // reuse stale pixels, and unrelated edits don't invalidate every card.
    ready: LinkedHashMap<Arc<Card>, Bytes>,
    pending: HashMap<Arc<Card>, watch::Receiver<Option<Bytes>>>,
}

impl Entries {
    fn trim(&mut self) {
        while self.ready.len() > self.max {
            self.ready.pop_front();
        }
    }
}

#[derive(Clone)]
pub(crate) struct Images {
    font: Option<FontArc>,
    entries: Arc<Mutex<Entries>>,
    slots: Arc<Semaphore>,
}

impl Images {
    pub fn new(font: Option<FontArc>) -> Self {
        let workers = std::thread::available_parallelism()
            .map_or(1, usize::from)
            .min(4);
        Self {
            font,
            entries: Arc::default(),
            slots: Arc::new(Semaphore::new(workers)),
        }
    }

    pub fn load(web: &Path) -> Self {
        // Both Linux distributions ship the same font beside the web folder.
        // Local developer builds can also use an installed font.
        let mut paths = Vec::new();
        if let Some(root) = web.parent() {
            paths.push(root.join("fonts/wqy-microhei.ttc"));
        }
        paths.extend(
            [
                "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc",
                "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
                "C:/Windows/Fonts/msyh.ttc",
                "/System/Library/Fonts/PingFang.ttc",
                "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
            ]
            .map(PathBuf::from),
        );
        let font = paths
            .iter()
            .find_map(|path| FontArc::try_from_vec(std::fs::read(path).ok()?).ok());
        if font.is_none() {
            eprintln!("未找到可用的分享图字体，将使用公开封面或默认图片。");
        }
        Self::new(font)
    }

    pub async fn settings(&self, app: &App, conn: &mut sqlx::AnyConnection) -> Result<Arc<Value>> {
        let revision = db::revision(conn).await?;
        if let Some((version, settings)) = &self.entries.lock().unwrap().settings
            && version == &revision
        {
            return Ok(settings.clone());
        }
        let settings = Arc::new(app.settings(conn).await?);
        self.entries.lock().unwrap().settings = Some((revision, settings.clone()));
        Ok(settings)
    }

    pub async fn image(&self, settings: &Value, meta: &Value, article: bool) -> Option<Bytes> {
        let font = self.font.clone()?;
        let card = Card::new(settings, meta, article);
        self.cached(card, limit(settings), move |card| render(&font, card))
            .await
    }

    async fn cached<F>(&self, card: Card, max: usize, draw: F) -> Option<Bytes>
    where
        F: FnOnce(&Card) -> Option<Bytes> + Send + 'static,
    {
        let mut wait = {
            let mut entries = self.entries.lock().unwrap();
            entries.max = max;
            entries.trim();
            if let Some(image) = entries.ready.to_back(&card) {
                return Some(image.clone());
            }
            if let Some(wait) = entries.pending.get(&card) {
                wait.clone()
            } else {
                // Share even an uncached render between concurrent fetches.
                // The work survives a disconnected first client.
                let key = Arc::new(card);
                let (send, wait) = watch::channel(None);
                entries.pending.insert(key.clone(), wait.clone());
                let jobs = self.slots.clone();
                let state = self.entries.clone();
                tokio::spawn(async move {
                    let permit = jobs.acquire_owned().await.expect("render queue stays open");
                    let input = key.clone();
                    let output = tokio::task::spawn_blocking(move || {
                        let _permit = permit;
                        draw(&input)
                    })
                    .await
                    .ok()
                    .flatten();
                    let mut entries = state.lock().unwrap();
                    entries.pending.remove(&key);
                    if entries.max > 0
                        && let Some(bytes) = &output
                    {
                        entries.ready.insert(key, bytes.clone());
                        entries.trim();
                    }
                    send.send_replace(output);
                });
                wait
            }
        };
        wait.changed().await.ok()?;
        wait.borrow().clone()
    }
}

fn mix(a: Rgb, b: Rgb, alpha: f32) -> Rgb {
    std::array::from_fn(|i| (a[i] as f32 + (b[i] as f32 - a[i] as f32) * alpha) as u8)
}

struct Canvas(Vec<u8>);

impl Canvas {
    fn gradient(from: Rgb, to: Rgb) -> Self {
        // Reuse a diagonal ramp instead of interpolating each of 756,000 pixels.
        let ramp: Vec<u8> = (0..WIDTH + HEIGHT)
            .flat_map(|i| mix(from, to, i as f32 / (WIDTH + HEIGHT - 2) as f32))
            .collect();
        let mut rgb = Vec::with_capacity(WIDTH * HEIGHT * 3);
        for y in 0..HEIGHT {
            rgb.extend_from_slice(&ramp[3 * y..3 * (y + WIDTH)]);
        }
        Self(rgb)
    }

    fn rect(&mut self, x: usize, y: usize, w: usize, h: usize, color: Rgb) {
        for row in y..y + h {
            let i = (row * WIDTH + x) * 3;
            for p in self.0[i..i + w * 3].chunks_exact_mut(3) {
                p.copy_from_slice(&color);
            }
        }
    }

    fn line(
        &mut self,
        font: &FontArc,
        value: &str,
        size: f32,
        at: (f32, f32),
        color: Rgb,
        bold: bool,
    ) {
        let scaled = font.as_scaled(size);
        let mut pen = point(at.0, at.1 + scaled.ascent());
        for ch in value.chars() {
            let id = scaled.glyph_id(ch);
            let glyph = id.with_scale_and_position(size, pen);
            pen.x += scaled.h_advance(id);
            let Some(outline) = font.outline_glyph(glyph) else {
                continue;
            };
            let origin = outline.px_bounds().min;
            outline.draw(|x, y, alpha| {
                let x = x as i32 + origin.x as i32;
                let y = y as i32 + origin.y as i32;
                if !(0..HEIGHT as i32).contains(&y) || !(0..WIDTH as i32 - 1).contains(&x) {
                    return;
                }
                let i = (y as usize * WIDTH + x as usize) * 3;
                for offset in 0..=usize::from(bold) {
                    let pixel = &mut self.0[i + offset * 3..i + offset * 3 + 3];
                    let base = [pixel[0], pixel[1], pixel[2]];
                    pixel.copy_from_slice(&mix(base, color, alpha));
                }
            });
        }
    }
}

// Measure real glyph widths so CJK titles and long Latin words both fit.
fn wrap(font: &FontArc, value: &str, size: f32, max_width: f32, rows: usize) -> Vec<String> {
    let scaled = font.as_scaled(size);
    let width = |c| scaled.h_advance(scaled.glyph_id(c));
    let mut lines = Vec::new();
    let mut rest = value;
    while !rest.is_empty() && lines.len() < rows {
        let mut used = 0.;
        let mut space = None;
        let mut end = rest.len();
        for (i, c) in rest.char_indices() {
            let w = width(c);
            if i > 0 && used + w > max_width {
                end = space
                    .filter(|(_, x)| *x > max_width * 0.6)
                    .map_or(i, |(index, _)| index);
                break;
            }
            if c.is_whitespace() {
                space = Some((i, used));
            }
            used += w;
        }
        let mut line = rest[..end].trim_end().to_owned();
        rest = rest[end..].trim_start();
        if lines.len() + 1 == rows && !rest.is_empty() {
            let mut total = line.chars().map(width).sum::<f32>() + width('…');
            while total > max_width
                && let Some(c) = line.pop()
            {
                total -= width(c);
            }
            line.push('…');
        }
        lines.push(line);
    }
    lines
}

fn render(font: &FontArc, card: &Card) -> Option<Bytes> {
    let [accent, start, end, title, secondary, muted] = card.colors;
    let mut canvas = Canvas::gradient(start, end);
    canvas.rect(72, 68, 10, 34, accent);
    canvas.rect(72, 510, 1056, 2, mix(end, accent, 0.55));
    canvas.rect(1100, 556, 28, 8, accent);
    for line in wrap(font, &card.label, 34., 1000., 1) {
        canvas.line(font, &line, 34., (104., 66.), secondary, false);
    }
    let lines = wrap(font, &card.title, 78., 1056., 2);
    let top = if lines.len() == 1 { 209. } else { 161. };
    for (i, line) in lines.iter().enumerate() {
        canvas.line(font, line, 78., (72., top + 92. * i as f32), title, true);
    }
    for (i, line) in wrap(font, &card.description, 35., 1056., 2)
        .iter()
        .enumerate()
    {
        canvas.line(
            font,
            line,
            35.,
            (72., 375. + 46. * i as f32),
            secondary,
            false,
        );
    }
    for line in wrap(font, &card.footer, 31., 984., 1) {
        canvas.line(font, &line, 31., (72., 544.), muted, false);
    }
    let mut jpeg = Vec::with_capacity(64 * 1024);
    Encoder::new(&mut jpeg, 88)
        .encode(&canvas.0, WIDTH as u16, HEIGHT as u16, ColorType::Rgb)
        .ok()?;
    Some(jpeg.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn card(title: &str) -> Card {
        Card::new(
            &json!({"siteTitle":"QuillStack"}),
            &json!({"title":title}),
            true,
        )
    }

    #[test]
    fn settings_and_content_determine_the_card_without_an_article_cutoff() {
        let mut settings =
            json!({"seo":{"ogImageGenerationLimit":3},"ogImage":{"primaryColor":"#aBc"}});
        assert_eq!(limit(&settings), 3);
        settings["seo"]["ogImageCacheLimit"] = json!(0);
        assert_eq!(limit(&settings), 0);
        assert_eq!(limit(&Value::Null), 10);
        let item = json!({"title":"新文章", "excerpt":"内容", "slug":"hello"});
        let input = Card::new(&settings, &item, true);
        assert_eq!(input.colors[0], [170, 187, 204]);
        settings["ogImage"]["primaryColor"] = json!("#123456");
        assert!(input != Card::new(&settings, &item, true));
        assert!(card("before") != card("after"));
    }

    #[tokio::test]
    async fn lru_eviction_and_zero_limit_never_prevent_rendering() {
        let images = Images::new(None);
        let count = Arc::new(AtomicUsize::new(0));
        for (title, max, draws) in [
            ("a", 2, 1),
            ("b", 2, 2),
            ("a", 2, 2),
            ("c", 2, 3),
            ("b", 2, 4),
            ("b", 1, 4),
            ("b", 0, 5),
            ("b", 0, 6),
            ("b", 1, 7),
        ] {
            let calls = count.clone();
            let output = images
                .cached(card(title), max, move |c| {
                    calls.fetch_add(1, Ordering::Relaxed);
                    Some(Bytes::copy_from_slice(c.title.as_bytes()))
                })
                .await
                .unwrap();
            assert_eq!(output, title);
            assert_eq!(count.load(Ordering::Relaxed), draws);
            assert!(images.entries.lock().unwrap().ready.len() <= max);
        }
    }

    #[tokio::test]
    async fn concurrent_requests_share_one_render_and_failures_are_retried() {
        let images = Images::new(None);
        let count = Arc::new(AtomicUsize::new(0));
        let generate = || {
            let calls = count.clone();
            images.cached(card("shared"), 0, move |_| {
                calls.fetch_add(1, Ordering::Relaxed);
                Some(Bytes::from_static(b"shared"))
            })
        };
        let result = tokio::join!(generate(), generate(), generate(), generate());
        assert_eq!(count.load(Ordering::Relaxed), 1);
        assert_eq!(result.0, Some(Bytes::from_static(b"shared")));
        assert_eq!(result.0, result.3);
        assert_eq!(images.cached(card("retry"), 1, |_| None).await, None);
        assert!(
            images
                .cached(card("retry"), 1, |_| Some(Bytes::new()))
                .await
                .is_some()
        );
        assert!(images.entries.lock().unwrap().pending.is_empty());
    }
}
