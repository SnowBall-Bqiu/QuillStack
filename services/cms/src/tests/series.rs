use super::*;

const FIRST: &str = "/api/public/articles/resolve?prefix=posts&key=first";

#[tokio::test]
async fn series_are_public_in_order_and_survive_export_and_reimport() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let app = service(pool.clone());
    let setup = json!({"siteTitle":"新站","author":"作者","email":"hello@example.org","siteUrl":"https://example.org"});
    api(&app, "POST", "/api/admin/initialize", setup, 200).await;
    for (slug, order, year) in [
        ("late", None, 2020),
        ("second", Some(2), 2021),
        ("later", None, 2021),
        ("first", Some(1), 2022),
        ("secret", Some(1), 2023),
        ("future", Some(1), 2999),
        ("other", Some(1), 2022),
    ] {
        let series = if slug == "other" {
            "其他"
        } else {
            " 手记 "
        };
        let data = json!({
            "id":slug, "title":slug, "content":"正文", "series":series,"seriesOrder":order,
            "draft":slug=="secret", "publishedAt":format!("{year}-01-01T00:00:00Z")
        });
        api(&app, "POST", "/api/admin/articles", data, 200).await;
    }
    let links = ["first", "second", "late", "later"].map(|slug| json!({"slug":slug,"title":slug}));
    let first = api(&app, "GET", FIRST, Value::Null, 200).await;
    assert_eq!(first["series"], "手记");
    assert_eq!(first["seriesOrder"], 1);
    assert_eq!(first["seriesLinks"], json!(links));

    let exported =
        package::unpack(&call(&app, "GET", "/api/admin/export", true, vec![], 200).await).unwrap();
    let round = db::open("sqlite::memory:").await.unwrap();
    package::import(&round, &MediaStore::temporary(), exported, false, true)
        .await
        .unwrap();
    let replay = service(round);
    assert_eq!(
        api(&replay, "GET", FIRST, Value::Null, 200).await["seriesLinks"],
        json!(links)
    );

    // Removing or renaming the series must also remove the old index entry.
    let uri = "/api/admin/articles/second";
    let current = api(&app, "GET", uri, Value::Null, 200).await;
    for bad in [json!(0), json!(-1), json!(1.5), json!("1"), json!(1000001)] {
        api(
            &app,
            "PUT",
            uri,
            json!({"seriesOrder":bad,"editVersion":current["editVersion"]}),
            400,
        )
        .await;
    }
    let updated = api(
        &app,
        "PUT",
        uri,
        json!({"series":"","editVersion":current["editVersion"]}),
        200,
    )
    .await;
    assert!(updated.get("series").is_none() && updated.get("seriesOrder").is_none());
    let changed = api(&app, "GET", FIRST, Value::Null, 200).await;
    assert_eq!(
        changed["seriesLinks"],
        json!([links[0], links[2], links[3]])
    );
    api(
        &app,
        "PUT",
        uri,
        json!({"seriesOrder":1,"editVersion":updated["editVersion"]}),
        400,
    )
    .await;
}
