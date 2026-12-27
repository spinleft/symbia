//! Public profile edits use only the browser session. Neither a guessed
//! account nor an Agent token can select whose details are changed.
#[allow(dead_code)]
mod support;

use base64::{Engine as _, engine::general_purpose::STANDARD};
use image::{RgbImage, codecs::jpeg::JpegEncoder};
use reqwest::{Method, RequestBuilder, header};
use serde_json::{Value, json};
use support::Api;

const PROFILE: &str = "/home/profile";

fn request(client: &Api, method: Method) -> RequestBuilder {
    client
        .site_request(method, PROFILE)
        .header("x-symbia-account", "alice")
}

async fn read(request: RequestBuilder) -> Value {
    let response = request.send().await.unwrap();
    assert_eq!(response.status(), 200);
    assert_eq!(
        response.headers()[header::CACHE_CONTROL],
        "private, no-store"
    );
    response.json().await.unwrap()
}

async fn rejected(request: RequestBuilder, status: u16) {
    assert_eq!(request.send().await.unwrap().status(), status);
}

fn photo(width: u32, height: u32) -> String {
    let mut jpeg = vec![];
    JpegEncoder::new(&mut jpeg)
        .encode_image(&RgbImage::new(width, height))
        .unwrap();
    // Include a JPEG comment to ensure public output is derived from pixels.
    jpeg.splice(
        2..2,
        [0xff, 0xfe, 0, 9, b'p', b'r', b'i', b'v', b'a', b't', b'e'],
    );
    format!("data:image/jpeg;base64,{}", STANDARD.encode(jpeg))
}

#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn profile_is_bound_to_the_current_account_and_rejects_invalid_edits_atomically() {
    support::isolated(|server| async move {
        let guest = &server.guest;
        let alice = guest.login("alice").await;
        let bob = guest.login("bob").await;
        let saved = read(request(&alice, Method::GET)).await;
        let data = json!({"name":"新名字","bio":"测试"});
        rejected(request(guest, Method::GET), 401).await;
        rejected(request(guest, Method::POST).json(&data), 401).await;
        rejected(request(&bob, Method::POST).json(&data), 409).await;
        rejected(alice.site_request(Method::POST, PROFILE).json(&data), 409).await;
        rejected(
            request(&alice, Method::GET).header("sec-fetch-site", "same-site"),
            403,
        )
        .await;
        rejected(
            request(&alice.with_token("personal"), Method::POST).json(&data),
            403,
        )
        .await;
        rejected(
            request(&alice, Method::POST)
                .header(header::ORIGIN, "https://elsewhere.invalid")
                .json(&data),
            403,
        )
        .await;
        for body in [
            json!({"id":"bob","name":"新名字","bio":""}),
            json!({"role":"admin","name":"新名字","bio":""}),
            json!({"name":"  ","bio":""}),
            json!({"name":"上下\n两行","bio":""}),
            json!({"name":"名字","bio":"\u{0}"}),
            json!({"name":"名".repeat(33),"bio":""}),
            json!({"name":"名字","bio":"文".repeat(161)}),
        ] {
            rejected(request(&alice, Method::POST).json(&body), 400).await;
        }
        for avatar in [
            "https://elsewhere.invalid/avatar.jpg".into(),
            "/home/avatar/other".into(),
            "data:image/jpeg;base64,invalid".into(),
            "data:image/jpeg;base64,/9j/AAAA/9k=".into(),
            photo(3, 4),
            photo(513, 513),
        ] {
            rejected(
                request(&alice, Method::POST)
                    .json(&json!({"name":"新名字","bio":"","avatar":avatar})),
                422,
            )
            .await;
        }
        let huge = format!(
            "data:image/jpeg;base64,{}",
            STANDARD.encode(vec![0u8; 512 * 1024 + 1])
        );
        rejected(
            request(&alice, Method::POST).json(&json!({"name":"新名字","bio":"","avatar":huge})),
            413,
        )
        .await;
        assert_eq!(read(request(&alice, Method::GET)).await, saved);
        guest.html("/home/author?id=alice", 404).await;
    })
    .await;
}

#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn profile_updates_public_views_and_replaces_or_removes_only_the_current_photo() {
    support::isolated(|server| async move {
        let guest = &server.guest;
        let alice = guest.login("alice").await;
        let save = |body: Value| read(request(&alice, Method::POST).json(&body));
        let name = "🍃".repeat(32);
        let bio = "写".repeat(160);
        let initial = save(json!({"name":name,"bio":bio})).await;
        assert_eq!(
            initial,
            json!({"user":{"id":"alice","name":name,"bio":bio,"avatar":null}})
        );
        guest.html("/home/author?id=alice", 404).await;
        alice
            .post("/items", json!({"title":"测试","body":"一篇公开帖子"}))
            .await;
        let first =
            save(json!({"name":"  观 <星>  ","bio":" 第一行\r\n第二行 ","avatar":photo(512,512)}))
                .await;
        let url = first["user"]["avatar"].as_str().unwrap();
        assert!(url.starts_with("/home/avatar/"));
        assert_eq!(
            first,
            json!({"user":{"id":"alice","name":"观 <星>","bio":"第一行\n第二行","avatar":url}})
        );
        let picture = guest.site_request(Method::GET, url).send().await.unwrap();
        assert_eq!(picture.status(), 200);
        assert_eq!(picture.headers()[header::CONTENT_TYPE], "image/jpeg");
        let pixels = picture.bytes().await.unwrap();
        assert!(!pixels.windows(7).any(|w| w == b"private"));
        assert_eq!(image::load_from_memory(&pixels).unwrap().width(), 512);
        assert_eq!(
            read(request(&guest.login("alice").await, Method::GET)).await,
            first
        );
        let page: Value =
            serde_json::from_str(&guest.html("/home/author?id=alice", 200).await).unwrap();
        assert_eq!(page["author"], first["user"]);
        let public = guest.get("/state").await;
        let profile = public["users"]
            .as_array()
            .unwrap()
            .iter()
            .find(|user| user["id"] == "alice")
            .unwrap();
        assert_eq!(profile["avatar"], url);
        assert_eq!(profile["name"], "观 <星>");
        let home = guest.html("/", 200).await;
        assert!(!home.contains(url) && !home.contains("观 <星>"));
        let state = alice.get("/state").await;
        assert_eq!(state["user"]["name"], "观 <星>");
        assert_eq!(state["user"]["avatar"], url);
        let unchanged = save(json!({"name":"新的名字","bio":""})).await;
        assert_eq!(unchanged["user"]["avatar"], url);
        let second = save(json!({"name":"新的名字","bio":"","avatar":photo(8,8)})).await;
        let next = second["user"]["avatar"].as_str().unwrap();
        assert_ne!(url, next);
        guest.html(url, 404).await;
        let removed = save(json!({"name":"新的名字","bio":"","avatar":null})).await;
        assert_eq!(removed["user"]["avatar"], Value::Null);
        guest.html(next, 404).await;
        assert_eq!(read(request(&alice, Method::GET)).await, removed);
    })
    .await;
}
