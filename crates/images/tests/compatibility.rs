use flate2::read::GzDecoder;
use serde_json::{Value, json};
use symbia_domain::{digest, parse};
use symbia_images::prepare;

fn fixtures() -> Value {
    serde_json::from_reader(GzDecoder::new(&include_bytes!("fixtures.json.gz")[..])).unwrap()
}

#[test]
fn normalized_upload_signatures() {
    let data = fixtures();
    let records = data["records"].as_array().unwrap();
    assert_eq!(records.len(), 17);
    for record in records {
        let mut body = parse("/items", &record["body"]).unwrap();
        assert_eq!(body["questions"], json!([]));
        body["images"][0]["data"] = record["webp"].clone();
        assert_eq!(
            digest(&json!(["/items", "", body])),
            record["signature"].as_str().unwrap(),
            "{}",
            record["label"]
        );
    }
}

#[tokio::test]
#[ignore = "requires a trusted SYMBIA_VIPS_LIBRARY (8.18.8)"]
async fn image_compatibility() {
    // Frozen conversion bytes and digests of the current request contract.
    let fixtures = fixtures();
    let mut differences = vec![];
    for fixture in fixtures["records"].as_array().unwrap() {
        let label = fixture["label"].as_str().unwrap();
        let mut body = parse("/items", &fixture["body"]).unwrap();
        if let Err(problem) = prepare(&mut body).await {
            differences.push(format!("{label} failed: {problem}"));
            continue;
        }
        if body["images"][0]["data"] != fixture["webp"] {
            differences.push(format!("{label} WebP bytes differ"));
        } else if digest(&json!(["/items", "", body])) != fixture["signature"] {
            differences.push(format!("{label} idempotency signature differs"));
        }
    }
    assert!(differences.is_empty(), "{differences:?}");
    let mut large = json!({"images":[{"data":fixtures["oversized"]}]});
    assert_eq!(prepare(&mut large).await.unwrap_err().status, 422);
}
