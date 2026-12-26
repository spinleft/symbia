use symbia_client::{Discussion, Entry, ItemDetail};

pub(super) fn entry(i: usize) -> Entry {
    Entry {
        id: format!("item-{i}"),
        title: format!("条件对照 {i} · Comparison"),
        questions: vec![],
        invite: String::new(),
        version: 3,
        status: "published".into(),
        conditions: "相同环境".into(),
        tags: vec!["实验".into()],
        author: "author".into(),
        body: "Fixed test conditions.".into(),
        negatives: 0,
        comments: 0,
        likes: 0,
        bookmarks: 0,
        images: vec![],
        progress: None,
        summary: None,
        created_at: Some("2026-01-01T00:00:00Z".into()),
    }
}
pub(super) fn detail(n: usize) -> ItemDetail {
    let evidence = (1..n)
        .map(|i| Discussion {
            id: format!("report-{i}"),
            question_id: None,
            claim_id: None,
            author: "tester".into(),
            body: format!("对照记录 {i} · Result"),
            used_version: Some(2),
            linked_version: Some(3),
            outcome: Some(if i % 3 == 0 { "failure" } else { "success" }.to_owned()),
            created_at: format!("2026-01-{:02}T12:{:02}:00Z", i % 28 + 1, i / 28 % 60),
        })
        .collect();
    ItemDetail {
        item: entry(0),
        graph: Default::default(),
        links: vec![],
        backlinks: vec![],
        next_backlink_cursor: None,
        comments: vec![],
        evidence,
        practices: vec![],
        answers: vec![],
        revisions: vec![],
        related: vec![],
        progress: None,
        progress_failed: false,
    }
}
