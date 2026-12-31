use crate::app::{Error, Result};
use quick_xml::{
    Reader,
    events::{BytesStart, Event},
};
use serde::Serialize;
use std::io::Cursor;

pub(super) const BLOCKED: &[&str] = &[
    "htm", "html", "xhtml", "xht", "shtml", "mht", "mhtml", "hta", "css", "js", "mjs", "cjs",
    "jsx", "ts", "tsx", "wasm", "xml", "xsl", "xslt", "svgz", "swf", "php", "php3", "php4", "php5",
    "php7", "php8", "phps", "phtml", "phar", "asp", "aspx", "ascx", "jsp", "jspx", "cgi",
    "htaccess", "htpasswd", "exe", "dll", "com", "scr", "msi", "msp", "msix", "appx", "bat", "cmd",
    "ps1", "psm1", "psd1", "vbs", "vbe", "wsf", "wsh", "jse", "reg", "lnk", "url", "scf", "sh",
    "bash", "zsh", "fish", "py", "pyw", "pl", "rb", "jar", "apk", "dmg", "iso", "docm", "dotm",
    "xlsm", "xlam", "xltm", "xlsb", "pptm", "potm", "ppam", "ppsm", "sldm",
];

pub(super) const DEFAULTS: &[&str] = &["png", "jpeg", "webp", "gif", "avif"];

#[derive(Serialize)]
pub(super) struct Format {
    pub id: &'static str,
    pub label: &'static str,
    pub mime: &'static str,
    pub extensions: &'static [&'static str],
    pub group: &'static str,
}

// The first extension is the canonical suffix for newly stored files.
macro_rules! preset {
    ($group:literal, $id:literal, $label:literal, $mime:literal $(, $alias:literal)?) => {
        Format {
            group: $group,
            id: $id,
            label: $label,
            mime: $mime,
            extensions: &[$($alias,)? $id],
        }
    };
}

#[rustfmt::skip]
pub(super) const FORMATS: &[Format] = &[
    preset!("图片", "png", "PNG", "image/png"),
    preset!("图片", "jpeg", "JPEG", "image/jpeg", "jpg"),
    preset!("图片", "webp", "WebP", "image/webp"),
    preset!("图片", "gif", "GIF", "image/gif"),
    preset!("图片", "avif", "AVIF", "image/avif"),
    preset!("图片", "bmp", "BMP", "image/bmp"),
    preset!("图片", "ico", "ICO", "image/x-icon"),
    preset!("图片", "svg", "SVG", "image/svg+xml"),
    preset!("图片", "tiff", "TIFF", "image/tiff"),
    preset!("图片", "tif", "TIF", "image/tiff"),
    preset!("图片", "heic", "HEIC", "image/heic"),
    preset!("图片", "heif", "HEIF", "image/heif"),
    preset!("图片", "jxl", "JPEG XL", "image/jxl"),
    preset!("文档", "txt", "TXT", "text/plain"),
    preset!("文档", "md", "Markdown", "text/markdown"),
    preset!("文档", "csv", "CSV", "text/csv"),
    preset!("文档", "pdf", "PDF", "application/pdf"),
    preset!("文档", "rtf", "RTF", "application/rtf"),
    preset!("文档", "doc", "DOC", "application/msword"),
    preset!("文档", "docx", "DOCX", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
    preset!("文档", "xls", "XLS", "application/vnd.ms-excel"),
    preset!("文档", "xlsx", "XLSX", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
    preset!("文档", "ppt", "PPT", "application/vnd.ms-powerpoint"),
    preset!("文档", "pptx", "PPTX", "application/vnd.openxmlformats-officedocument.presentationml.presentation"),
    preset!("压缩包", "zip", "ZIP", "application/zip"),
    preset!("压缩包", "rar", "RAR", "application/vnd.rar"),
    preset!("压缩包", "7z", "7Z", "application/x-7z-compressed"),
    preset!("压缩包", "tar", "TAR", "application/x-tar"),
    preset!("压缩包", "gz", "GZip", "application/gzip"),
    preset!("压缩包", "bz2", "BZip2", "application/x-bzip2"),
    preset!("压缩包", "xz", "XZ", "application/x-xz"),
    preset!("音频", "mp3", "MP3", "audio/mpeg"),
    preset!("音频", "wav", "WAV", "audio/wav"),
    preset!("音频", "flac", "FLAC", "audio/flac"),
    preset!("音频", "ogg", "OGG", "audio/ogg"),
    preset!("音频", "aac", "AAC", "audio/aac"),
    preset!("音频", "m4a", "M4A", "audio/mp4"),
    preset!("视频", "mp4", "MP4", "video/mp4"),
    preset!("视频", "webm", "WebM", "video/webm"),
    preset!("视频", "avi", "AVI", "video/x-msvideo"),
    preset!("视频", "mov", "MOV", "video/quicktime"),
    preset!("视频", "mkv", "MKV", "video/x-matroska"),
];

pub(super) fn preset(ext: &str) -> Option<&'static Format> {
    FORMATS
        .iter()
        .find(|f| f.extensions.iter().any(|e| e.eq_ignore_ascii_case(ext)))
}

pub(crate) fn known_extension(ext: &str) -> bool {
    preset(ext).is_some()
}

pub(crate) fn image_mime(ext: &str) -> Option<&'static str> {
    preset(ext)
        .map(|f| f.mime)
        .filter(|mime| mime.starts_with("image/"))
}

// Resolving an old file must not depend on today's upload preferences.
pub(crate) fn mime(ext: &str) -> Option<&'static str> {
    if !(1..=16).contains(&ext.len())
        || !ext.bytes().all(|b| b.is_ascii_alphanumeric())
        || BLOCKED.iter().any(|v| v.eq_ignore_ascii_case(ext))
    {
        return None;
    }
    Some(preset(ext).map_or("application/octet-stream", |f| f.mime))
}

// Some containers have multiple valid extensions. Only identify a family
// here, then check the claimed subtype below where it can be distinguished.
fn signature(b: &[u8]) -> Option<&'static str> {
    if b.get(4..8) == Some(b"ftyp") {
        return match b.get(8..12)? {
            b"avif" | b"avis" => Some("avif"),
            b"heic" | b"heix" | b"hevc" | b"hevx" => Some("heic"),
            b"mif1" | b"msf1" => Some("heif"),
            b"qt  " => Some("mov"),
            b"M4A " | b"M4B " => Some("m4a"),
            b"isom" | b"iso2" | b"iso3" | b"iso4" | b"iso5" | b"iso6" | b"mp41" | b"mp42"
            | b"avc1" | b"dash" | b"M4V " => Some("mp4"),
            _ => None,
        };
    }
    if b.starts_with(b"RIFF") {
        return match b.get(8..12)? {
            b"WEBP" => Some("webp"),
            b"WAVE" => Some("wav"),
            b"AVI " => Some("avi"),
            _ => None,
        };
    }
    const MAGIC: &[(&[u8], &str)] = &[
        (b"\x89PNG\r\n\x1a\n", "png"),
        (b"\xff\xd8\xff", "jpeg"),
        (b"GIF87a", "gif"),
        (b"GIF89a", "gif"),
        (b"BM", "bmp"),
        (b"\0\0\x01\0", "ico"),
        (b"II*\0", "tiff"),
        (b"MM\0*", "tiff"),
        (b"\xff\x0a", "jxl"),
        (b"\0\0\0\x0cJXL \r\n\x87\n", "jxl"),
        (b"%PDF-", "pdf"),
        (b"{\\rtf", "rtf"),
        (b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1", "doc"),
        (b"PK\x03\x04", "zip"),
        (b"PK\x05\x06", "zip"),
        (b"PK\x07\x08", "zip"),
        (b"Rar!\x1a\x07\0", "rar"),
        (b"Rar!\x1a\x07\x01\0", "rar"),
        (b"7z\xbc\xaf\x27\x1c", "7z"),
        (b"\x1f\x8b\x08", "gz"),
        (b"BZh", "bz2"),
        (b"\xfd7zXZ\0", "xz"),
        (b"ID3", "mp3"),
        (b"fLaC", "flac"),
        (b"OggS", "ogg"),
        (b"\x1a\x45\xdf\xa3", "webm"),
    ];
    if let Some((_, id)) = MAGIC.iter().find(|(prefix, _)| b.starts_with(prefix)) {
        return Some(id);
    }
    match b {
        [0xff, second, ..] if second & 0xf6 == 0xf0 => Some("aac"),
        [0xff, second, ..] if second & 0xe6 == 0xe2 => Some("mp3"),
        _ if b.get(257..262) == Some(b"ustar") => Some("tar"),
        _ => None,
    }
}

fn office_document(bytes: &[u8], main_part: &str) -> bool {
    // Inspect the names only. Never decompress a user-supplied document.
    let Ok(zip) = zip::ZipArchive::new(Cursor::new(bytes)) else {
        return false;
    };
    zip.index_for_name("[Content_Types].xml").is_some()
        && zip.index_for_name(main_part).is_some()
        && !zip.file_names().any(|name| {
            name.rsplit('/')
                .next()
                .is_some_and(|n| n.eq_ignore_ascii_case("vbaProject.bin"))
        })
}

pub(super) fn check_contents(ext: &str, bytes: &[u8]) -> Result<()> {
    if bytes.is_empty() {
        return Err(Error::bad("文件为空"));
    }
    let Some(f) = preset(ext) else {
        // Unknown formats have no trustworthy signature. Serve them only as
        // downloads; disallow recognizable executable headers as well.
        if bytes.starts_with(b"MZ") || bytes.starts_with(b"\x7fELF") || bytes.starts_with(b"#!") {
            return Err(Error::bad("不支持上传可执行文件或脚本"));
        }
        return Ok(());
    };
    let actual = signature(bytes);
    let valid = match (f.id, actual) {
        ("svg", None) => {
            return static_svg(bytes).then_some(()).ok_or_else(|| {
                Error::bad("仅支持静态 SVG，请移除脚本、事件、外链、样式和非绘图元素")
            });
        }
        ("txt" | "csv" | "md", _) => std::str::from_utf8(bytes).is_ok() && !bytes.contains(&0),
        ("docx", Some("zip")) => office_document(bytes, "word/document.xml"),
        ("pptx", Some("zip")) => office_document(bytes, "ppt/presentation.xml"),
        ("xlsx", Some("zip")) => office_document(bytes, "xl/workbook.xml"),
        ("xls" | "ppt", Some("doc"))
        | ("tif", Some("tiff"))
        | ("m4a", Some("mp4"))
        | ("mkv", Some("webm"))
        | ("heif", Some("heic"))
        | ("heic", Some("heif")) => true,
        _ => actual == Some(f.id),
    };
    if valid {
        return Ok(());
    }
    if let Some(detected) = actual.and_then(preset) {
        return Err(Error::bad(format!(
            "扩展名是 {}，实际为 {}，请更正扩展名",
            ext.to_ascii_uppercase(),
            detected.label
        )));
    }
    Err(Error::bad(if image_mime(ext).is_some() {
        "无法识别图片文件头，请检查文件是否完整、格式是否受支持"
    } else if matches!(f.id, "txt" | "csv" | "md") {
        "请上传 UTF-8 编码的文本文件"
    } else {
        "无法识别文件头，请检查文件是否完整、扩展名是否正确"
    }))
}

// This is a static drawing subset, not a sanitizer for active SVG documents.
// No styles, namespaced elements, embedded content, links or CSS escapes.
fn drawing_element(tag: &BytesStart<'_>, root: bool) -> bool {
    const ELEMENTS: &[&[u8]] = &[
        b"g",
        b"path",
        b"rect",
        b"circle",
        b"ellipse",
        b"line",
        b"polyline",
        b"polygon",
        b"title",
        b"desc",
        b"text",
        b"tspan",
        b"defs",
        b"linearGradient",
        b"radialGradient",
        b"stop",
    ];
    const ATTRIBUTES: &[&[u8]] = &[
        b"viewBox",
        b"width",
        b"height",
        b"preserveAspectRatio",
        b"version",
        b"id",
        b"role",
        b"x",
        b"y",
        b"x1",
        b"x2",
        b"y1",
        b"y2",
        b"cx",
        b"cy",
        b"r",
        b"rx",
        b"ry",
        b"dx",
        b"dy",
        b"fx",
        b"fy",
        b"d",
        b"points",
        b"transform",
        b"opacity",
        b"fill",
        b"fill-opacity",
        b"fill-rule",
        b"color",
        b"stroke",
        b"stroke-width",
        b"stroke-linecap",
        b"stroke-linejoin",
        b"stroke-opacity",
        b"stroke-miterlimit",
        b"stroke-dasharray",
        b"stroke-dashoffset",
        b"font-family",
        b"font-size",
        b"font-weight",
        b"text-anchor",
        b"dominant-baseline",
        b"gradientUnits",
        b"gradientTransform",
        b"offset",
        b"stop-color",
        b"stop-opacity",
    ];
    if root {
        if tag.name().as_ref() != b"svg" {
            return false;
        }
    } else if !ELEMENTS.contains(&tag.name().as_ref()) {
        return false;
    }
    for attr in tag.attributes() {
        let Ok(attr) = attr else {
            return false;
        };
        let key = attr.key.as_ref();
        let value = attr.value.as_ref();
        if root && key == b"xmlns" && value == b"http://www.w3.org/2000/svg" {
            continue;
        }
        if !ATTRIBUTES.contains(&key)
            || !value.iter().all(|b| {
                b.is_ascii_alphanumeric() || b.is_ascii_whitespace() || b"#%.,-_+()".contains(b)
            })
        {
            return false;
        }
        // Paint references can point only to an ID inside this document.
        if value.windows(3).any(|v| v.eq_ignore_ascii_case(b"url"))
            && !(matches!(key, b"fill" | b"stroke")
                && value
                    .strip_prefix(b"url(#")
                    .and_then(|v| v.strip_suffix(b")"))
                    .is_some_and(|id| {
                        !id.is_empty()
                            && id
                                .iter()
                                .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(b))
                    }))
        {
            return false;
        }
    }
    true
}

fn static_svg(data: &[u8]) -> bool {
    let Ok(text) = std::str::from_utf8(data) else {
        return false;
    };
    let mut reader = Reader::from_str(text);
    reader.config_mut().enable_all_checks(true);
    reader.config_mut().expand_empty_elements = true;
    let mut depth = 0u32;
    let mut root = false;
    let mut declared = false;
    loop {
        match reader.read_event() {
            Ok(Event::Decl(decl)) if !declared && !root => {
                if let Some(enc) = decl.encoding()
                    && !enc.is_ok_and(|e| e.eq_ignore_ascii_case(b"utf-8"))
                {
                    return false;
                }
                declared = true;
            }
            Ok(Event::Start(tag)) if depth < 128 => {
                if (root && depth == 0) || !drawing_element(&tag, depth == 0) {
                    return false;
                }
                depth += 1;
                root = true;
            }
            Ok(Event::End(_)) if depth > 0 => depth -= 1,
            Ok(Event::Text(t)) if depth > 0 || t.iter().all(u8::is_ascii_whitespace) => {}
            Ok(Event::Comment(_)) => {}
            Ok(Event::Eof) => return root && depth == 0,
            _ => return false,
        }
    }
}
