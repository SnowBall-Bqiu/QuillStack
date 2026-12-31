use super::*;
use axum::{Json, Router, body::Bytes, extract::Path, http::Uri, routing::post};

// Exercise the actual HTTP client, including provider-specific request bodies.
// These routes are local fixtures in the test binary, never service overrides.
async fn provider(
    Path((provider, scenario)): Path<(String, String)>,
    uri: Uri,
    body: Bytes,
) -> (StatusCode, Json<Value>) {
    if provider == "geetest" {
        assert_eq!(uri.query(), Some("captcha_id=site"));
        let form: url::form_urlencoded::Parse<'_> = url::form_urlencoded::parse(&body);
        let fields = form
            .into_owned()
            .collect::<std::collections::HashMap<_, _>>();
        assert_eq!(fields["lot_number"], "sample-lot");
        assert_eq!(
            fields["sign_token"],
            "b942c8a2c24255991cae8f5986250695e8e9e64ccb42cadb908e8e9414ccb07f"
        );
        assert_eq!(fields["gen_time"], "1234567890");
        assert_eq!(fields["pass_token"], "sample-pass");
        assert_eq!(fields["captcha_output"], "sample-output");
        assert_eq!(fields.len(), 5);
    } else {
        let request: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(
            request,
            json!({"secret":"server-only","response":"sample-proof"})
        );
    }
    let mut status = StatusCode::OK;
    let response = match scenario.as_str() {
        "valid" if provider == "geetest" => json!({"result":"success","status":"success"}),
        "valid" => json!({"success":true,"action":"signup","hostname":"BLOG.EXAMPLE"}),
        "expired" => {
            json!({"success":false,"result":"fail","reason":"expired","error-codes":["timeout-or-duplicate"]})
        }
        "wrong-origin" => json!({"success":true,"action":"signup","hostname":"other.example"}),
        "wrong-action" => json!({"success":true,"action":"login","hostname":"blog.example"}),
        "unavailable" => {
            status = StatusCode::SERVICE_UNAVAILABLE;
            json!({"success":true})
        }
        _ => json!({"success":false,"result":"fail"}),
    };
    (status, Json(response))
}

#[tokio::test]
async fn three_verifiers_and_outages() {
    let routes = Router::new().route("/{provider}/{scenario}", post(provider));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, routes).await.unwrap() });
    let cfg = json!({"siteKey":"site","secret":"server-only","hostnames":["blog.example"]});
    for name in config::PROVIDERS {
        let token = if name == "geetest" {
            json!({"captcha_id":"site","lot_number":"sample-lot","gen_time":1234567890,"pass_token":"sample-pass","captcha_output":"sample-output"})
        } else {
            json!("sample-proof")
        };
        for (scenario, status) in [
            ("valid", 200),
            ("invalid", 403),
            ("expired", 403),
            ("unavailable", 503),
            ("wrong-origin", 403),
            ("wrong-action", 403),
        ] {
            if scenario.starts_with("wrong-") && name != "turnstile" {
                continue;
            }
            let url = format!("http://{addr}/{name}/{scenario}");
            let res = request(name, "signup", &cfg, &token, &url).await;
            assert_eq!(
                res.map(|_| 200).unwrap_or_else(|e| e.0.as_u16()),
                status,
                "{name}/{scenario}"
            );
        }
    }
    server.abort();
}
