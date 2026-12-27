//! The collection's public search must apply the author filter before paging.
#[allow(dead_code)]
mod support;

use serde_json::{Value, json};
use std::collections::HashSet;

async fn page(api: &support::Api, params: &[(&str, &str)]) -> Value {
    let query = url::form_urlencoded::Serializer::new(String::new())
        .extend_pairs(params)
        .finish();
    serde_json::from_str(&api.html(&format!("/home/collection?{query}"), 200).await).unwrap()
}

#[tokio::test]
#[ignore = "requires a local TEST_DATABASE_URL with CREATEDB"]
async fn scoped_collection_finds_older_posts_and_preserves_public_versions() {
    support::isolated(|server| async move {
        let api = &server.guest;
        sqlx::raw_sql(
            "UPDATE users SET name='同名读者' WHERE id IN ('alice','bob');
             INSERT INTO items(id,author,title,body,created_at,version)
                SELECT 'older-'||n,'alice','笔记',repeat('x',900)||' Orbit',now()-interval '1 day',n
                FROM generate_series(1,25) n;
             INSERT INTO items(id,author,title,body)
                SELECT 'recent-'||n,'bob','笔记','Orbit' FROM generate_series(1,160) n;
             INSERT INTO items(id,author,title,body,status,agent) VALUES
                ('retired','alice','笔记','Orbit','withdrawn',NULL),
                ('draft','alice','笔记','Orbit','draft',NULL),
                ('bot','alice','笔记','Orbit','published','curator'),
                ('question','alice','补充','', 'published',NULL);
             INSERT INTO questions(id,item,author,body) VALUES ('ask','question','alice','这里的 50% 是什么？');
             INSERT INTO item_images(id,item,position,caption,data) VALUES ('cover','question',0,'公开图片','bytes');"
        ).execute(&server.db).await.unwrap();

        let all = page(api,&[("q","同名 笔记 ORBIT")]).await;
        assert!(all["items"].as_array().unwrap().iter().all(|item| item["author"]=="bob"));
        let first = page(api,&[("author","alice"),("q","同名 笔记 ORBIT")]).await;
        let rows = first["items"].as_array().unwrap();
        assert_eq!(rows.len(),20);
        let mut seen = HashSet::new();
        for item in rows {
            assert_eq!(item["author"],"alice");
            assert_eq!(item["authorName"],"同名读者");
            assert_eq!(item["id"],format!("older-{}",item["version"]));
            assert!(seen.insert(item["id"].as_str().unwrap().to_owned()));
        }
        // All matches have an identical timestamp. Removing the last one
        // on the first page must not invalidate the continuation.
        sqlx::query("UPDATE items SET status='withdrawn' WHERE id=$1")
            .bind(rows.last().unwrap()["id"].as_str().unwrap())
            .execute(&server.db).await.unwrap();
        let second = page(api,&[("author","alice"),("q","同名 笔记 ORBIT"),
            ("before",first["next"].as_str().unwrap())]).await;
        assert!(second["next"].is_null());
        for item in second["items"].as_array().unwrap() {
            assert!(seen.insert(item["id"].as_str().unwrap().to_owned()));
        }
        assert_eq!(seen.len(),25);
        let exact = page(api,&[("q","同名 补充 50%")]).await;
        assert_eq!(exact["items"].as_array().unwrap().len(),1);
        assert_eq!(exact["items"][0]["questions"][0]["body"],"这里的 50% 是什么？");
        assert_eq!(exact["items"][0]["images"],json!([{"id":"cover"}]));
        assert_eq!(page(api,&[("q","100%")]).await["items"],json!([]));
        for invalid in ["author=","before=bad","q=a&q=b","account=alice","q=%00"] {
            api.html(&format!("/home/collection?{invalid}"),400).await;
        }
        api.html(&format!("/home/collection?q={}","a".repeat(241)),400).await;
    }).await;
}
