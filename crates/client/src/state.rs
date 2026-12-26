use super::*;

#[derive(Clone, Debug, Deserialize)]
pub struct Change {
    pub cursor: String,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangePage {
    pub instance_id: String,
    pub cursor: String,
    pub has_more: bool,
    pub reset: bool,
    pub changes: Vec<Change>,
}
pub(super) fn number(s: &str) -> Result<i64, Failure> {
    if s.is_empty()
        || s.len() > 19
        || !s.bytes().all(|b| b.is_ascii_digit())
        || (s.len() > 1 && s.starts_with('0'))
    {
        return Err(Failure::Invalid);
    }
    s.parse().map_err(|_| Failure::Invalid)
}

#[derive(Debug, Clone)]
pub struct Position {
    pub location: Location,
    pub tab: usize,
    pub offset: f32,
    pub focus: Option<String>,
}

impl Position {
    pub fn at(location: Location) -> Self {
        Self {
            location,
            tab: 0,
            offset: 0.,
            focus: None,
        }
    }
}

/// Only navigation metadata goes into history. Going back always re-authorizes
/// the previous view against the server, including progress and source links.
pub struct ReaderState {
    pub position: Position,
    pub result: Option<Result<Page, Failure>>,
    pub cursor: String,
    pub instance_id: Option<String>,
    generation: u64,
    history: Vec<Position>,
}
impl ReaderState {
    pub fn new(location: Location) -> Self {
        Self {
            position: Position::at(location),
            result: None,
            cursor: "0".into(),
            instance_id: None,
            generation: 0,
            history: Vec::new(),
        }
    }
    pub fn has_parent(&self) -> bool {
        !self.history.is_empty()
    }
    pub fn open(&mut self, location: Location, offset: f32) {
        self.position.offset = offset;
        self.history.push(self.position.clone());
        self.position = Position::at(location);
        self.invalidate();
    }
    pub fn restore(&mut self, location: Location) {
        let previous = self
            .history
            .iter()
            .rposition(|p| p.location == location)
            .map(|i| self.history.split_off(i).remove(0));
        self.position = previous.unwrap_or_else(|| Position::at(location));
        self.invalidate();
    }
    pub fn back(&mut self) {
        self.position = self
            .history
            .pop()
            .unwrap_or_else(|| Position::at(Location::new(Route::Home)));
        self.invalidate();
    }
    pub fn invalidate(&mut self) -> u64 {
        self.generation = self.generation.wrapping_add(1);
        self.result = None;
        self.generation
    }
    pub fn generation(&self) -> u64 {
        self.generation
    }
    pub fn complete(&mut self, token: u64, result: Result<Page, Failure>) -> bool {
        if token != self.generation {
            return false;
        }
        self.result = Some(result);
        true
    }
    /// Every public type can indirectly reference another object. Discard the
    /// complete projection on a change instead of trying to patch stale edges.
    pub fn apply(&mut self, page: &ChangePage) -> Result<bool, Failure> {
        if page.instance_id.is_empty() {
            return Err(Failure::Invalid);
        }
        if self
            .instance_id
            .as_ref()
            .is_some_and(|id| id != &page.instance_id)
        {
            // A different database can reuse both item IDs and cursor values.
            // Discard even the previous route, and restart the stream at zero.
            self.position = Position::at(Location::new(Route::Home));
            self.history.clear();
            self.cursor = "0".into();
            self.instance_id = Some(page.instance_id.clone());
            self.invalidate();
            return Ok(true);
        }
        let first_poll = self.instance_id.is_none();
        self.instance_id = Some(page.instance_id.clone());
        let mut seq = number(&self.cursor)?;
        if page.reset {
            if page.cursor != "0" || !page.changes.is_empty() || page.has_more {
                return Err(Failure::Invalid);
            }
        } else {
            let end = number(&page.cursor)?;
            if end <= seq && !page.has_more {
                // The first render may have finished against a different
                // database immediately before the stream was opened.
                if first_poll {
                    self.invalidate();
                    return Ok(true);
                }
                return Ok(false);
            }
            for item in &page.changes {
                let n = number(&item.cursor)?;
                if n <= seq {
                    return Err(Failure::Invalid);
                }
                seq = n;
            }
            if page.changes.is_empty() || seq != end {
                return Err(Failure::Invalid);
            }
        }
        self.invalidate();
        self.cursor.clone_from(&page.cursor);
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn parse(path: &str) -> Option<Location> {
        Location::parse(&Url::parse(&format!("https://example.org{path}")).unwrap())
    }
    #[test]
    fn deep_links_and_search_are_lossless() {
        for path in [
            "/",
            "/explore?center=concept-7&cursor=42",
            "/knowledge?cursor=11",
            "/questions?status=partial&q=example&cursor=40",
            "/practices?q=test&cursor=20",
            "/i/entry-1#e-test",
            "/i/entry-1?backlinkCursor=opaque%2B%2F%3D%26%23#backlinks",
            "/i/question-2#revision-3",
            "/answers/abcd",
            "/search?q=%E8%AE%B0%E5%BD%95+%23%26",
        ] {
            let location = parse(path).unwrap();
            assert_eq!(location.path(), path);
        }
        for path in [
            "/explore?center=bad%2Fpath",
            "/explore?cursor=-1",
            "/questions?status=invalid",
            "/questions?cursor=-1",
            "/i/question-2%2f..",
            "/i/question-2?backlinkCursor=",
            "/i/question-2?backlinkCursor=%00",
            "/settings#mcp-tokens",
            "/proposals?id=private-item",
            "/unknown",
        ] {
            assert!(parse(path).is_none());
        }
        for address in [
            "http://example.org",
            "https://x:y@localhost",
            "file:///tmp/secret",
        ] {
            assert!(Endpoint::parse(address).is_none());
        }
        assert!(parse(&format!("/search?q={}", "🎞".repeat(121))).is_none());
    }
    #[test]
    fn notifications_link_to_the_most_specific_visible_discussion() {
        assert_eq!(
            Location::discussion("entry", Some("reply"), Some("topic")).path(),
            "/i/entry#c-reply"
        );
        assert_eq!(
            Location::discussion("entry", None, Some("topic")).path(),
            "/i/entry#q-topic"
        );
        assert_eq!(Location::discussion("entry", None, None).path(), "/i/entry");
    }
    #[test]
    fn independent_question_status_and_practice_search_keep_their_scope() {
        let start = parse("/questions?status=resolved&cursor=40").unwrap();
        assert_eq!(
            start.route.search("a&b".into()).path(),
            "/questions?status=resolved&q=a%26b"
        );
        assert_eq!(
            parse("/practices?cursor=20")
                .unwrap()
                .route
                .search("a".into())
                .path(),
            "/practices?q=a"
        );
        let citation: Source = serde_json::from_value(serde_json::json!({
            "id":"i","title":"Experiment","linkedVersion":4,"version":5,"claimId":"point"
        }))
        .unwrap();
        assert_eq!(citation.route().path(), "/i/i");
        assert_eq!(citation.claim.as_deref(), Some("point"));
    }

    #[test]
    fn invalidation_rejects_late_writes_and_never_restores_html() {
        let mut state = ReaderState::new(parse("/").unwrap());
        state.position.tab = 2;
        state.position.focus = Some("entry-1".into());
        let first = state.generation();
        state.open(parse("/i/entry-1#original").unwrap(), -70.);
        assert!(!state.complete(first, Ok(Page::List(vec![]))));
        let second = state.generation();
        state.back();
        assert!(!state.complete(second, Err(Failure::Unavailable)));
        assert!(state.result.is_none());
        assert_eq!(state.position.offset, -70.);
        assert_eq!(state.position.tab, 2);
        assert_eq!(state.position.focus.as_deref(), Some("entry-1"));
    }
    #[test]
    fn stream_advances_only_after_complete_pages() {
        let mut state = ReaderState::new(parse("/i/entry-1").unwrap());
        let pending = state.generation();
        let mut changes = ChangePage {
            instance_id: "a".into(),
            cursor: "9007199254740999".into(),
            reset: false,
            has_more: true,
            changes: vec![Change {
                cursor: "9007199254740999".into(),
            }],
        };
        assert!(state.apply(&changes).unwrap());
        assert!(!state.complete(pending, Ok(Page::List(vec![]))));
        changes.has_more = false;
        assert!(!state.apply(&changes).unwrap());
        changes.cursor = "9007199254741000".into();
        assert_eq!(state.apply(&changes), Err(Failure::Invalid));
        assert_eq!(state.cursor, "9007199254740999");
        assert!(
            state
                .apply(&ChangePage {
                    instance_id: "a".into(),
                    reset: true,
                    has_more: false,
                    changes: vec![],
                    cursor: "0".into()
                })
                .unwrap()
        );
        assert_eq!(state.cursor, "0");
        for bad in ["-1", "0.1", "+1", "01", "9223372036854775808"] {
            assert!(number(bad).is_err());
        }
    }
    #[test]
    fn first_empty_poll_rechecks_the_initial_snapshot_once() {
        let mut state = ReaderState::new(parse("/").unwrap());
        let pending = state.generation();
        let page = ChangePage {
            instance_id: "a".into(),
            reset: false,
            has_more: false,
            changes: vec![],
            cursor: "0".into(),
        };
        assert!(state.apply(&page).unwrap());
        assert!(!state.complete(pending, Ok(Page::List(vec![]))));
        assert!(!state.apply(&page).unwrap());
    }
    #[test]
    fn replaced_database_drops_history_and_old_stream_position() {
        let mut state = ReaderState::new(parse("/i/old").unwrap());
        state.open(parse("/i/reused").unwrap(), -30.);
        state.instance_id = Some("old".into());
        state.cursor = "7".into();
        let late = state.generation();
        let page = ChangePage {
            instance_id: "new".into(),
            cursor: "7".into(),
            reset: false,
            has_more: false,
            changes: vec![],
        };
        assert!(state.apply(&page).unwrap());
        assert_eq!(state.cursor, "0");
        assert_eq!(state.position.location.route, Route::Home);
        assert!(!state.has_parent());
        assert!(!state.complete(late, Ok(Page::List(vec![]))));
    }
    #[test]
    fn practice_and_discussion_claims_resolve_to_their_actual_sources() {
        let claim = |kind: &str, item: Option<&str>| {
            serde_json::from_value::<Claim>(serde_json::json!({
                "id":"a","status":"candidate","sourceId":"sample","sourceKind":kind,"item":item,"sourceRef":"ref",
                "sourceVersion":1,"title":"record","author":"person","kind":"observation",
                "body":"reading","excerpt":"text","conditions":"","version":1,"concepts":[]
            }))
            .unwrap()
        };
        assert_eq!(claim("practice", None).source().path(), "/p/sample");
        assert_eq!(
            claim("question", Some("i")).source().path(),
            "/i/i#q-sample"
        );
        assert_eq!(claim("comment", Some("i")).source().path(), "/i/i#c-sample");
        assert_eq!(
            claim("evidence", Some("i")).source().path(),
            "/i/i#e-sample"
        );
    }

    #[test]
    fn public_posts_are_eligible_without_opt_in() {
        let mut post: Entry = serde_json::from_value(serde_json::json!({
            "id":"a","title":"hello","version":1,"status":"published","conditions":"","tags":[]
        }))
        .unwrap();
        assert!(post.progress_eligible());
        post.status = "withdrawn".into();
        assert!(!post.progress_eligible());
    }
}
