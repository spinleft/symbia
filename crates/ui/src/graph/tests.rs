use super::*;
use symbia_client::{
    Card, Change, ChangePage, Page, Practice, Progress, ProgressSource, ReaderState, Report, Source,
};

#[test]
fn member_and_ai_answers_follow_their_own_question_and_keep_distinct_links() {
    use crate::presentation::{Action, build};
    use symbia_client::{Answer, Position, Question};
    let mut d = fixtures::detail(2);
    let item = d.item.id.clone();
    d.item.questions = ["first", "second"]
        .into_iter()
        .enumerate()
        .map(|(n, id)| Question {
            id: id.into(),
            item_id: item.clone(),
            author: "writer".into(),
            revision: 1,
            body: format!("Question {n}"),
            status: if n == 0 { "resolved" } else { "partial" }.into(),
            demands: n as u32 + 2,
            title: d.item.title.clone(),
        })
        .collect();
    assert_eq!(d.item.popular(), 5);
    let mut reply = d.evidence.pop().unwrap();
    reply.question_id = Some("first".into());
    reply.body = "Member response".into();
    reply.id = "reply".into();
    d.comments.push(reply);
    d.answers.push(Answer {
        id: "response".into(),
        item_id: item,
        question_id: "second".into(),
        question: "Question 1".into(),
        version: Some(3),
        answer: "Separate response".into(),
        sources: vec![],
        blocks: vec![],
        created_at: None,
    });
    let map = Map::new(&d, false);
    let linked = |source: &str, target: &str| {
        map.model.edges.iter().any(|edge| {
            map.model.nodes[edge.from].key.1 == source && map.model.nodes[edge.to].key.1 == target
        })
    };
    assert!(linked("reply", "first"));
    assert!(linked("response", "second"));
    assert!(!linked("response", "first"));
    let pos = Position::at(d.item.questions[0].location());
    let view = build(&Page::Item(Box::new(d)), &pos, true);
    let q = view.target.unwrap();
    assert_eq!(view.rows[q + 1].anchor.as_deref(), Some("c-reply"));
    assert_eq!(view.rows[q + 2].anchor.as_deref(), Some("q-second"));
    assert!(matches!(&view.rows[q+1].links[0].1,Action::Go(loc) if *loc == pos.location));
    assert_eq!(
        view.rows
            .iter()
            .filter(|row| row.body == "Member response")
            .count(),
        1
    );
}

#[test]
fn backlink_pages_keep_the_item_and_graph_and_stop_at_the_last_page() {
    use crate::presentation::{Action, build};
    use symbia_client::{ItemLink, Position};
    let mut detail = fixtures::detail(1);
    detail.graph.next_cursor = Some(99);
    detail.related.push(fixtures::entry(2));
    detail.next_backlink_cursor = Some("after+a".into());
    detail.backlinks.push(ItemLink {
        target: "a".into(),
        title: "First citation".into(),
        status: "current".into(),
        version: 3,
        current_version: Some(3),
        purpose: "evidence".into(),
        note: None,
    });
    let start = Position::at(Location::new(Route::Item(detail.item.id.clone())));
    let first = build(&Page::Item(Box::new(detail.clone())), &start, true);
    let next = first
        .rows
        .iter()
        .flat_map(|r| &r.links)
        .find_map(|(_, action)| match action {
            Action::Go(loc) if matches!(loc.route, Route::Backlinks { .. }) => Some(loc.clone()),
            _ => None,
        })
        .unwrap();
    assert_eq!(next.path(), "/i/item-0?backlinkCursor=after%2Ba#backlinks");
    detail.next_backlink_cursor = None;
    detail.backlinks[0].target = "b".into();
    detail.backlinks[0].title = "Last citation".into();
    let last = build(&Page::Item(Box::new(detail)), &Position::at(next), true);
    assert_eq!(
        last.rows[last.target.unwrap()].anchor.as_deref(),
        Some("backlinks")
    );
    assert_eq!(last.rows[0].anchor.as_deref(), Some("original"));
    assert_eq!(last.aside.len(), first.aside.len());
    assert!(last.rows.iter().any(|r| r.title.contains("Last citation")));
    assert!(!last.rows.iter().any(|r| r.title.contains("First citation")));
    assert!(last.rows.iter().any(|r| matches!(&r.primary, Some(Action::Go(loc)) if loc.path() == "/explore?center=item-0&cursor=99")));
    let mut links = last.rows.iter().flat_map(|r| &r.links);
    assert!(links.clone().any(
        |(_, action)| matches!(action, Action::Go(loc) if loc.path() == "/i/item-0#backlinks")
    ));
    assert!(!links.any(|(_, action)| matches!(action, Action::Go(loc) if matches!(loc.route, Route::Backlinks { .. }))));
}

#[test]
fn recommendations_create_no_edges_and_each_backlink_keeps_its_purpose() {
    let mut page = fixtures::detail(1);
    page.related.push(fixtures::entry(3));
    let child = fixtures::entry(4);
    page.related.push(child.clone());
    assert_eq!(Map::new(&page, true).len(), 1);
    for purpose in ["evidence", "reading"] {
        page.backlinks.push(symbia_client::ItemLink {
            target: child.id.clone(),
            title: child.title.clone(),
            version: 1,
            current_version: Some(child.version),
            purpose: purpose.into(),
            status: "current".into(),
            note: None,
        });
    }
    let map = Map::new(&page, true);
    assert_eq!(map.len(), 2);
    assert_eq!(map.model.edges.len(), 2);
    for edge in &map.model.edges {
        assert_eq!((edge.from, edge.to), (1, 0));
        assert!(edge.why.contains("v1"));
    }
    assert!(map.model.edges[0].why.contains("Evidence"));
    assert!(map.model.edges[1].why.contains("Further reading"));
    assert_eq!(map.model.nodes[0].key.2, Some(3));
}
#[test]
fn withdrawn_practice_removes_dependent_updates_and_late_responses() {
    let mut detail = fixtures::detail(2);
    detail.practices.push(Practice {
        id: "report-1".into(),
        author: "alice".into(),
        created_at: None,
        entry: Report {
            title: "公开实践".into(),
            summary: String::new(),
            conditions: String::new(),
            outcome: "failure".into(),
        },
        links: vec![Source {
            item_id: None,
            source_ref: None,
            claim: None,
            id: detail.item.id.clone(),
            title: detail.item.title.clone(),
            category: "item".into(),
            version: Some(3),
            used_version: Some(2),
            linked_version: Some(3),
            evidence_id: Some("report-1".into()),
        }],
    });
    let update = Card {
        version: 1,
        item_version: 3,
        conditions: String::new(),
        summary: "Summary derived from withdrawn evidence".into(),
        question: String::new(),
        created_at: None,
        sources: vec![ProgressSource {
            id: "report-1".into(),
            kind: "practice".into(),
            excerpt: "old excerpt".into(),
            outcome: None,
        }],
    };
    detail.progress = Some(Progress {
        current: Some(update),
        history: vec![],
        pending: false,
    });
    let mut state = ReaderState::new(Location::new(Route::Item(detail.item.id.clone())));
    let original = state.generation();
    let mut map = Map::new(&detail, false);
    assert_eq!(map.model.edges.len(), 4);
    assert_eq!(map.len(), 4);
    map.pick(2);
    let key = map.bookmark();
    let weak = Rc::downgrade(&map.model);
    assert!(state.complete(original, Ok(Page::Item(Box::new(detail.clone())))));
    assert!(
        state
            .apply(&ChangePage {
                instance_id: "test".into(),
                cursor: "1".into(),
                changes: vec![Change { cursor: "1".into() }],
                has_more: false,
                reset: false
            })
            .unwrap()
    );
    drop(map);
    assert!(weak.upgrade().is_none());
    assert!(!state.complete(original, Ok(Page::Item(Box::new(detail.clone())))));
    detail.practices.clear();
    let mut after = Map::new(&detail, false);
    assert!(!after.restore(&key));
    assert_eq!(after.len(), 2);
    assert!(
        after
            .model
            .nodes
            .iter()
            .all(|n| !matches!(n.key.0, Kind::Practice | Kind::Progress))
    );
    assert!(after.model.nodes.iter().any(|n| n.key.0 == Kind::Evidence));
}
#[test]
fn time_and_outcome_filters_rebuild_both_views_and_keep_unknowns_separate() {
    let mut detail = fixtures::detail(5);
    detail.evidence[3].created_at.clear();
    let mut map = Map::new(&detail, true);
    map.apply(Op::Unknown);
    assert_eq!(map.len(), 2);
    assert!(map.row(1, true).unwrap().meta.contains("Date unknown"));
    map.apply(Op::Earlier);
    assert_eq!(map.len(), 4);
    map.apply(Op::Earlier);
    assert_eq!(map.len(), 3);
    map.apply(Op::AllTime);
    for _ in 0..3 {
        map.apply(Op::Filter);
    }
    assert_eq!(map.len(), 2);
    assert!(map.model.nodes[map.layout.order[1]].warning);
    assert_eq!(map.row(1, true).unwrap().tone as u8, Tone::Warning as u8);
    map.pick_next(1);
    map.apply(Op::Follow);
    assert_eq!(map.selected, 0);
}
#[test]
fn refresh_preserves_geometry_but_resolves_selection_against_live_nodes() {
    let mut d = fixtures::detail(16);
    let mut original = Map::new(&d, true);
    original.apply(Op::Earlier);
    original.apply(Op::Next(2));
    original.apply(Op::Zoom(1.5));
    original.apply(Op::Pan((14., 31.)));
    let key = original.bookmark();
    let viewport = original.viewport();
    let model = Rc::downgrade(&original.model);
    drop(original);
    assert!(model.upgrade().is_none());
    d.evidence.remove(0);
    let mut fresh = Map::new(&d, true);
    assert!(fresh.restore(&key));
    fresh.resume(viewport);
    assert_eq!(fresh.bookmark(), key);
    assert_eq!(fresh.viewport().offset, viewport.offset);
    assert_eq!(fresh.camera.scale, 1.5);
    assert_eq!(fresh.viewport().dated_cutoff, viewport.dated_cutoff);
    let selected_id = &fresh.model.nodes[fresh.selected].key.1;
    d.evidence.retain(|row| row.id != *selected_id);
    let mut withdrawn = Map::new(&d, true);
    assert!(!withdrawn.restore(&key));
    assert_eq!(withdrawn.selected, 0);
}

#[test]
fn every_node_in_a_thousand_has_a_unique_cell_and_roundtrips() {
    let mut map = Map::new(&fixtures::detail(1_000), true);
    assert_eq!(map.layout.cells.len(), 1_000);
    let mut visited = HashSet::new();
    for n in 0..1_000 {
        map.pick_next(1);
        assert!(visited.insert(map.selected));
        assert_eq!(map.slot(), (n + 1) % 1000);
        assert_eq!(map.hit((0., 0.)), Some(map.selected));
        assert!(
            map.layout
                .visible(map.camera, (640., 480.))
                .contains(&map.selected)
        );
        let row = map.row(map.slot(), true).unwrap();
        assert!(matches!(row.primary,Some(Command::Map(Op::Pick(i)))if i==map.selected));
    }
    assert!(
        map.layout.visible(map.camera, (400., 250.)).len()
            < map.layout.visible(map.camera, (1200., 860.)).len()
    );
    let point = (109., -47.);
    let anchor = map.camera.world(point);
    map.camera.zoom(point, 1.6);
    let p = map.camera.world(point);
    assert!((p.0 - anchor.0).hypot(p.1 - anchor.1) < 0.001);
    map.apply(Op::Zoom(0.001));
    assert_eq!(map.camera.scale, 0.20);
    map.apply(Op::Home);
    map.apply(Op::Nearest((-1, 0)));
    assert_ne!(map.selected, 0);
    assert_eq!(map.hit((0., 0.)), Some(map.selected));
}

#[test]
fn explicit_claim_links_are_versioned_and_disputed_edges_warn() {
    use symbia_client::{Claim, Concept, ItemLink, Relation};
    let mut page = fixtures::detail(1);
    let claim = |id: &str| Claim {
        id: id.into(),
        status: "candidate".into(),
        item: Some(page.item.id.clone()),
        source_id: page.item.id.clone(),
        source_kind: "item".into(),
        correction: String::new(),
        title: page.item.title.clone(),
        author: "writer".into(),
        kind: "observation".into(),
        body: "Test claim".into(),
        conditions: "same setup".into(),
        excerpt: "original".into(),
        version: 2,
        source_ref: page.item.id.clone(),
        source_version: page.item.version,
        concepts: vec![Concept {
            id: "one".into(),
            name: "test".into(),
            description: String::new(),
        }],
    };
    page.graph.claims = vec![claim("a"), claim("b")];
    page.graph.relations.push(Relation {
        id: "r".into(),
        left_claim: "a".into(),
        right_claim: "b".into(),
        kind: "supports".into(),
        reason: "test".into(),
        conditions: "under load".into(),
        uncertainty: "limited sample".into(),
        disputed: true,
        left_item: Some(page.item.id.clone()),
        right_item: Some(page.item.id.clone()),
        left_title: "A".into(),
        right_title: "B".into(),
    });
    page.links.push(ItemLink {
        target: "changed".into(),
        title: "reference".into(),
        version: 1,
        current_version: Some(2),
        purpose: "evidence".into(),
        status: "changed".into(),
        note: None,
    });
    let model = Model::build(&page, true);
    assert_eq!(
        model
            .nodes
            .iter()
            .filter(|n| n.key.0 == Kind::Concept)
            .count(),
        1
    );
    assert_eq!(
        model
            .nodes
            .iter()
            .filter(|n| n.key.0 == Kind::Claim && n.warning)
            .count(),
        2
    );
    assert!(
        model
            .edges
            .iter()
            .any(|e| e.why.contains("Disputed") && e.why.contains("under load"))
    );
    assert!(
        model
            .nodes
            .iter()
            .any(|n| n.key.1 == "changed" && n.warning)
    );
    page.graph.claims.pop();
    page.links[0].status = "withdrawn".into();
    let updated = Model::build(&page, true);
    assert!(!updated.nodes.iter().any(|n| n.key.1 == "changed"));
    assert!(!updated.edges.iter().any(|e| e.why.contains("Disputed")));
}
