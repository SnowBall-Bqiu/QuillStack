use super::*;

#[test]
fn appearance_and_discovery_validation_matches_static_fields() {
    let initial = document(&fixture(), SETTINGS).unwrap();
    validate_settings(&initial).unwrap();
    let legacy = public_settings(initial.clone());
    assert!(legacy.get("branding").is_none());
    assert!(legacy["theme"].get("season").is_none());
    for mode in ["default", "auto", "spring", "summer", "autumn", "winter"] {
        let mut valid = initial.clone();
        valid["theme"] = json!({"season":mode,"primaryColor":"#12ABef",
            "seasons":{"winter":{"primaryColor":"#00ff99","heroImageUrl":""}}});
        valid["branding"] = json!({"logoUrl":"/uploads/logo.png","faviconUrl":"https://images.example/favicon.ico"});
        valid["backToTop"] = json!({"showAfter":0});
        valid["sitemap"] = json!({"priority":0.7,"changefreq":"monthly"});
        valid["seo"] = json!({"keywords":["文章","站点"],"rss":{"enabled":false,"title":"","description":"订阅"},
            "ogImageGenerationLimit":0,"twitterHandle":"@blog"});
        valid["ogImage"] = json!({"slogan":"博客","primaryColor":"#fff"});
        validate_settings(&valid).unwrap();
    }
    for (key, value) in [
        ("branding", json!([])),
        ("branding", json!({"logoUrl":"//other.example/a.png"})),
        ("branding", json!({"logoUrl":" /uploads/a.png"})),
        ("branding", json!({"faviconUrl":"http:///missing"})),
        ("branding", json!({"faviconUrl":false})),
        ("theme", json!({"primaryColor":"#abcd"})),
        ("theme", json!({"season":"fall"})),
        ("theme", json!({"seasons":[]})),
        ("theme", json!({"seasons":{"default":{}}})),
        ("theme", json!({"seasons":{"winter":7}})),
        (
            "theme",
            json!({"seasons":{"autumn":{"heroImageUrl":"media/a.png"}}}),
        ),
        (
            "theme",
            json!({"seasons":{"summer":{"heroImageUrl":"/\\invalid"}}}),
        ),
        (
            "theme",
            json!({"seasons":{"spring":{"primaryColor":"#12345x"}}}),
        ),
        ("backToTop", json!({"showAfter":-1})),
        ("sitemap", json!({"changefreq":"sometimes"})),
        ("sitemap", json!({"priority":1.01})),
        ("seo", json!({"keywords":["text",3]})),
        ("seo", json!({"rss":{"enabled":"yes"}})),
        ("seo", json!({"rss":{"title":123}})),
        ("seo", json!({"rss":{"description":[]}})),
        ("seo", json!({"ogImageGenerationLimit":0.5})),
        ("seo", json!({"ogImageCacheLimit":-1})),
        ("seo", json!({"ogImageCacheLimit":1.5})),
        ("ogImage", json!({"slogan":false})),
    ] {
        let mut settings = initial.clone();
        settings[key] = value;
        assert!(
            validate_settings(&settings).is_err(),
            "{key}: {}",
            settings[key]
        );
    }
}

async fn article_shell(app: &Router) -> String {
    String::from_utf8(
        call(
            app,
            "GET",
            "/api/public/document/posts/Old-Post",
            false,
            vec![],
            200,
        )
        .await,
    )
    .unwrap()
}

#[tokio::test]
async fn artwork_visibility_deletion_reset_and_export_round_trip() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let store = crate::media::MediaStore::temporary();
    let app = service_with_media(pool.clone(), store.clone());
    let assets = [
        "/media/logo.png",
        "/media/icon.ico",
        "/media/spring.webp",
        "/media/winter.jpg",
    ];
    let mut files = fixture();
    for name in assets {
        files.insert(format!("public{name}"), name.as_bytes().to_vec());
    }
    package::import(&pool, &store, files, false, true)
        .await
        .unwrap();
    let admin = "/api/admin/settings";
    let reader = "/api/public/settings";
    for name in assets {
        call(&app, "GET", name, false, vec![], 404).await;
        let preview = format!("/api/admin/media?path={name}");
        assert_eq!(
            call(&app, "GET", &preview, true, vec![], 200).await,
            name.as_bytes()
        );
    }
    let patch = json!({
        "branding":{"logoUrl":assets[0],"faviconUrl":"/media/icon.ico?v=1&size=32","extra":"private"},
        "theme":{"primaryColor":"#123456","season":"spring","seasons":{
            "spring":{"primaryColor":"#328f6a","heroImageUrl":assets[2],"extra":"private"},
            "summer":{"heroImageUrl":"https://images.example/a.jpg"},
            "winter":{"heroImageUrl":assets[3]}
        }}
    });
    let mut saved = put_current(&app, admin, patch, 200).await;
    assert!(
        saved
            .as_object_mut()
            .unwrap()
            .remove("editVersion")
            .is_some()
    );
    assert_eq!(api(&app, "GET", reader, Value::Null, 200).await, saved);
    assert!(saved["branding"].get("extra").is_none());
    assert!(saved["theme"]["seasons"]["spring"].get("extra").is_none());
    assert_eq!(
        saved["theme"]["seasons"]["spring"]["primaryColor"],
        "#328f6a"
    );
    assert_eq!(saved["theme"]["season"], "spring");
    assert_eq!(saved["theme"]["primaryColor"], "#123456");
    let html = article_shell(&app).await;
    assert_eq!(html.matches("rel=\"icon\"").count(), 1);
    assert!(html.contains("/media/icon.ico?v=1&amp;size=32\""));
    let exported =
        package::unpack(&call(&app, "GET", "/api/admin/export", true, vec![], 200).await).unwrap();
    let config = document(&exported, SETTINGS).unwrap();
    assert_eq!(config["branding"], saved["branding"]);
    assert_eq!(config["theme"], saved["theme"]);
    let round = db::open("sqlite::memory:").await.unwrap();
    let target = crate::media::MediaStore::temporary();
    package::import(&round, &target, exported, false, true)
        .await
        .unwrap();
    let restored = service_with_media(round.clone(), target);
    for name in assets {
        assert_eq!(
            call(&restored, "GET", name, false, vec![], 200).await,
            name.as_bytes()
        );
        api(
            &restored,
            "DELETE",
            &format!("/api/admin/media/library?path={name}"),
            Value::Null,
            409,
        )
        .await;
    }
    let patch = json!({"branding":{"logoUrl":"","faviconUrl":"https://cdn.example/logo.png?q=\"a\"&v=1"},
    "theme":{"primaryColor":null,"season":null,"seasons":{
        "spring":{"primaryColor":null,"heroImageUrl":""},"winter":null
    }}});
    let cleared = put_current(&restored, admin, patch, 200).await;
    assert!(
        article_shell(&restored)
            .await
            .contains("https://cdn.example/logo.png?q=&quot;a&quot;&amp;v=1")
    );
    assert_eq!(cleared["branding"]["logoUrl"], "");
    let stored = db::config(&mut round.acquire().await.unwrap(), SETTINGS)
        .await
        .unwrap();
    let theme = &stored["theme"];
    assert!(theme.get("primaryColor").is_none() && theme.get("season").is_none());
    assert!(theme["seasons"].get("winter").is_none());
    assert!(theme["seasons"]["spring"].get("primaryColor").is_none());
    assert_eq!(
        theme["seasons"]["summer"]["heroImageUrl"],
        "https://images.example/a.jpg"
    );
    put_current(
        &restored,
        admin,
        json!({"branding":null,"theme":{"seasons":null}}),
        200,
    )
    .await;
    assert!(
        article_shell(&restored)
            .await
            .contains(r#"rel="icon" href="/favicon.ico""#)
    );
    for name in assets {
        call(&restored, "GET", name, false, vec![], 404).await;
        api(
            &restored,
            "DELETE",
            &format!("/api/admin/media/library?path={name}"),
            Value::Null,
            200,
        )
        .await;
    }
}

#[tokio::test]
async fn layouts_and_content_templates_round_trip_on_both_page_types() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let app = service(pool);
    api(&app,"POST","/api/admin/initialize",json!({"siteTitle":"站点","author":"站主","email":"hi@example.org","siteUrl":"https://example.org"}),200).await;
    let endpoint = "/api/admin/settings";
    for layout in ["journal", "compact", "classic"] {
        let config = json!({"theme":{"layout":layout,"cardRadius":0,"readingWidth":750,"cardGap":16,"private":"not public"}});
        put_current(&app, endpoint, config, 200).await;
        let viewer = api(&app, "GET", "/api/public/settings", Value::Null, 200).await;
        assert_eq!(viewer["theme"]["layout"], layout);
        assert_eq!(viewer["theme"]["cardRadius"], 0);
        assert!(viewer["theme"].get("private").is_none());
    }
    for invalid in [
        json!({"layout":"foo"}),
        json!({"readingWidth":99999}),
        json!({"cardRadius":-1}),
        json!({"cardGap":12.5}),
    ] {
        put_current(&app, endpoint, json!({"theme":invalid}), 400).await;
    }
    put_current(
        &app,
        endpoint,
        json!({"theme":{"layout":null,"cardGap":null}}),
        200,
    )
    .await;
    let viewer = api(&app, "GET", "/api/public/settings", Value::Null, 200).await;
    assert!(viewer["theme"].get("layout").is_none());
    assert_eq!(viewer["theme"]["readingWidth"], 750);
    for (kind, read) in [
        ("articles", "articles/resolve?prefix=posts&key=product"),
        ("pages", "pages/product"),
    ] {
        let create = format!("/api/admin/{kind}");
        let payload = json!({"title":"模板","slug":"product","content":"文字","pageTemplate":"product","draft":false});
        let row = api(&app, "POST", &create, payload, 200).await;
        let path = format!("{create}/{}", field(&row, "id"));
        let public = format!("/api/public/{read}");
        for template in ["product", "docs", "article"] {
            put_current(&app, &path, json!({"pageTemplate":template}), 200).await;
            let view = api(&app, "GET", &public, Value::Null, 200).await;
            assert_eq!(view["pageTemplate"], template);
            assert_eq!(view["content"], "文字");
        }
        put_current(&app, &path, json!({"pageTemplate":"unknown"}), 400).await;
        assert_eq!(
            api(&app, "GET", &public, Value::Null, 200).await["pageTemplate"],
            "article"
        );
    }
}
