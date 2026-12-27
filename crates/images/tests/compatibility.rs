use base64::{Engine as _, engine::general_purpose::STANDARD};
use flate2::{Compression, Crc, read::GzDecoder, write::ZlibEncoder};
use serde_json::{Value, json};
use std::io::Write;
use symbia_domain::{digest, parse};
use symbia_images::prepare;

fn fixtures() -> Value {
    serde_json::from_reader(GzDecoder::new(&include_bytes!("fixtures.json.gz")[..])).unwrap()
}

#[test]
fn one_cover_and_four_images_fit_the_item_schema() {
    let mut body = json!({"title":"test","body":"post","images":[]});
    let image = json!({"data":"AQ==","caption":"image"});
    body["images"] = json!(vec![image.clone(); 5]);
    assert_eq!(parse("/items", &body).unwrap()["images"], body["images"]);
    body["images"].as_array_mut().unwrap().push(image);
    assert_eq!(parse("/items", &body).unwrap_err().status, 400);
}

#[tokio::test]
async fn edits_can_retain_images_without_reencoding_or_accept_uploads() {
    let route = "/items/{id}/edit";
    let mut request =
        json!({"expectedVersion":1,"title":"edit","body":"body","images":[{"id":"file"}]});
    let mut retained = parse(route, &request).unwrap();
    prepare(&mut retained).await.unwrap();
    assert_eq!(retained["images"], json!([{"id":"file","caption":""}]));
    assert!(parse("/items", &json!({"title":"new","images":[{"id":"file"}]})).is_err());
    for key in ["expectedVersion", "title", "body", "images"] {
        let mut incomplete = request.clone();
        incomplete.as_object_mut().unwrap().remove(key);
        assert!(parse(route, &incomplete).is_err());
    }
    request["images"][0]["data"] = json!("AQ==");
    assert!(parse(route, &request).is_err());
    request["images"][0] = json!({"data":"AQ=="});
    let mut invalid_image = parse(route, &request).unwrap();
    assert_eq!(prepare(&mut invalid_image).await.unwrap_err().status, 422);
    request["images"] = json!(vec![json!({"id":"image"}); 6]);
    assert!(parse(route, &request).is_err());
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
    // This 4001 x 4000 fixture used to exceed the 16 MP input ceiling.
    prepare(&mut large).await.unwrap();
}

// Use a compressed, solid grayscale image, so the test covers the full
// resolution without checking in a large fixture or allocating a raw frame.
fn png(width: u32, height: u32) -> String {
    fn chunk(bytes: &mut Vec<u8>, name: &[u8; 4], body: &[u8]) {
        let mut crc = Crc::new();
        crc.update(name);
        crc.update(body);
        bytes.extend_from_slice(&(body.len() as u32).to_be_bytes());
        bytes.extend_from_slice(name);
        bytes.extend_from_slice(body);
        bytes.extend_from_slice(&crc.sum().to_be_bytes());
    }
    let mut bytes = b"\x89PNG\r\n\x1a\n".to_vec();
    let mut header = width.to_be_bytes().to_vec();
    header.extend_from_slice(&height.to_be_bytes());
    header.extend_from_slice(&[8, 0, 0, 0, 0]);
    chunk(&mut bytes, b"IHDR", &header);
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::fast());
    let row = vec![0u8; width as usize + 1];
    for _ in 0..height {
        encoder.write_all(&row).unwrap();
    }
    chunk(&mut bytes, b"IDAT", &encoder.finish().unwrap());
    chunk(&mut bytes, b"IEND", &[]);
    STANDARD.encode(bytes)
}

#[tokio::test]
#[ignore = "requires a trusted SYMBIA_VIPS_LIBRARY (8.18.8)"]
async fn full_8k_upload_and_pixel_boundary() {
    let mut item = parse(
        "/items",
        &json!({"title":"8K","body":"preview","images":[{"data":png(8192, 4320)}]}),
    )
    .unwrap();
    prepare(&mut item).await.unwrap();
    let webp = STANDARD
        .decode(item["images"][0]["data"].as_str().unwrap())
        .unwrap();
    assert_eq!(&webp[8..16], b"WEBPVP8 ");
    assert_eq!(u16::from_le_bytes([webp[26], webp[27]]), 3840);
    assert_eq!(u16::from_le_bytes([webp[28], webp[29]]), 2025);
    let mut oversized = json!({"images":[{"data":png(8192, 4321)}]});
    assert_eq!(prepare(&mut oversized).await.unwrap_err().status, 422);
}
