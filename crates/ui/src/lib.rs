//! Shared GPUI reader. Desktop and Web only provide the platform and the URL.
mod graph;
#[cfg(all(feature = "graph-stress", not(target_family = "wasm")))]
pub use graph::stress::graph_stress;
mod host;
mod input;
#[cfg(target_family = "wasm")]
mod member;
#[cfg(not(target_family = "wasm"))]
mod native;
mod presentation;
use gpui::{prelude::*, *};
use host::Transport;
use input::Search;
use presentation::{Action as Command, Content, Row, Tone};
use std::time::Duration;
use symbia_client::{Endpoint, Failure, Location, Page, ReaderState, Route};

pub fn launch(app: Application, api: Endpoint, location: Location) {
    app.with_quit_mode(QuitMode::LastWindowClosed)
        .run(move |cx| {
            #[cfg(target_family = "wasm")]
            if cx
                .text_system()
                .add_fonts(vec![
                    std::borrow::Cow::Borrowed(
                        include_bytes!("../../web/fonts/IBMPlexSans-Regular.ttf").as_slice(),
                    ),
                    std::borrow::Cow::Borrowed(
                        include_bytes!("../../web/fonts/NotoSansSC-subset.ttf").as_slice(),
                    ),
                ])
                .is_err()
            {
                host::send("symbia:error");
                return;
            }
            let bounds = Bounds::centered(None, size(px(1160.), px(780.)), cx);
            let opening = cx.open_window(
                WindowOptions {
                    window_bounds: Some(WindowBounds::Windowed(bounds)),
                    ..Default::default()
                },
                move |window, cx| {
                    window.set_window_title("Symbia · 共栖");
                    host::ready(window);
                    cx.new(|cx| Reader::new(api, location, window, cx))
                },
            );
            cx.spawn(async move |cx| {
                if opening.await.is_err() {
                    #[cfg(target_family = "wasm")]
                    host::send("symbia:error");
                    #[cfg(not(target_family = "wasm"))]
                    eprintln!("Failed to open the Symbia window.");
                    cx.update(|cx| cx.quit());
                }
            })
            .detach();
            cx.activate(true);
        });
}

pub struct Reader {
    #[cfg(not(target_family = "wasm"))]
    native: Option<native::Panel>,
    #[cfg(target_family = "wasm")]
    personal: Option<member::Personal>,
    state: ReaderState,
    transport: Transport,
    active: Option<gpui::Task<()>>,
    focus: FocusHandle,
    search: Entity<Search>,
    panel: ScrollHandle,
    list: UniformListScrollHandle,
    content: Content,
    map_viewport: Option<graph::Viewport>,
    en: bool,
    dark: bool,
    reduced: bool,
    offline: bool,
    menu: bool,
    locate: bool,
}

impl Reader {
    pub fn visible_rows(&self) -> Option<usize> {
        self.state.result.as_ref()?.as_ref().ok().map(|_| {
            self.content
                .graph
                .as_ref()
                .map_or(self.content.rows.len(), graph::Map::len)
        })
    }
    pub fn new(
        api: Endpoint,
        location: Location,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let transport = Transport::new(api);
        let focus = cx.focus_handle();
        window.focus(&focus, cx);
        let search = cx.new(Search::new);
        #[cfg(not(target_family = "wasm"))]
        cx.observe_window_activation(window, |reader, window, cx| {
            reader.native_visibility(window.is_window_active(), cx)
        })
        .detach();
        cx.subscribe(
            &search,
            |this, _: Entity<Search>, event: &input::Submit, cx| {
                this.go(
                    Location::new(this.state.position.location.route.search(event.0.clone())),
                    cx,
                );
            },
        )
        .detach();
        let mut reader = Self {
            #[cfg(not(target_family = "wasm"))]
            native: None,
            #[cfg(target_family = "wasm")]
            personal: None,
            state: ReaderState::new(location),
            transport: transport.clone(),
            active: None,
            focus,
            search,
            panel: ScrollHandle::new(),
            list: UniformListScrollHandle::new(),
            content: Content::default(),
            map_viewport: None,
            en: host::read_setting("symbia-lang").as_deref() == Some("en"),
            dark: host::read_setting("symbia-theme").as_deref() == Some("dark"),
            reduced: host::reduced_motion(),
            offline: false,
            menu: false,
            locate: false,
        };
        reader.placeholder(cx);
        #[cfg(all(feature = "graph-stress", not(target_family = "wasm")))]
        if graph::stress::synthetic() {
            return reader;
        }
        host::connect(cx);
        #[cfg(target_family = "wasm")]
        member::connect(cx);
        reader.load(cx);
        // Poll only public changes. Keep no rendered copies across invalidations
        // and drain a paginated update before re-reading the current resource.
        cx.spawn(async move |view,cx|{
            let mut delay=1;
            let mut dirty=false;
            loop {
                cx.background_executor().timer(Duration::from_secs(delay)).await;
                if !host::visible(){delay=5;continue;}
                let Ok((cursor,instance))=view.update(cx,|reader,_|(reader.state.cursor.clone(),reader.state.instance_id.clone()))else{break;};
                match transport.poll(cursor,instance).await{
                    Ok(page)=>{
                        let result=view.update(cx,|reader,cx|{
                            let replaced=reader.state.instance_id.as_ref().is_some_and(|id|*id!=page.instance_id);
                            if reader.state.apply(&page)?{
                                if replaced {
                                    #[cfg(target_family = "wasm")]
                                    reader.dismiss_private(cx);
                                    #[cfg(not(target_family = "wasm"))]
                                    {reader.native=None;}
                                    reader.search.update(cx,|s,_|s.reset(String::new()));
                                    reader.map_viewport=None;
                                    host::navigate("/");
                                } else { reader.remember_view(); }
                                dirty=true;
                                reader.active=None;
                                reader.content=Content::default();
                                cx.notify();
                            }
                            if !page.has_more {
                                let was_offline=std::mem::take(&mut reader.offline);
                                let pending=matches!(&reader.state.result,Some(Ok(Page::Item(d))) if d.progress.as_ref().is_some_and(|p|p.pending));
                                if dirty||was_offline||pending{
                                    reader.remember_view();
                                    reader.refresh_public(cx);
                                }
                                dirty=false;
                            }
                            Ok::<(),Failure>(())
                        });
                        if !matches!(result,Ok(Ok(()))){delay=60;continue;}
                        delay=if page.has_more{0}else{15};
                    }
                    Err(_)=>{
                        if view.update(cx,|reader,cx|{reader.offline=true;cx.notify();}).is_err(){break;}
                        delay=(delay.max(5)*2).min(120);
                    }
                }
            }
        }).detach();
        reader
    }
    fn placeholder(&self, cx: &mut Context<Self>) {
        self.search.update(cx, |s, cx| {
            s.placeholder = match self.state.position.location.route {
                Route::Questions { .. } => self.t("搜索问题", "Search questions"),
                Route::Practices { .. } => self.t("搜索实践", "Search practices"),
                _ => self.t("搜索社区", "Search community"),
            }
            .into();
            cx.notify();
        });
    }
    fn t(&self, zh: &'static str, en: &'static str) -> &'static str {
        if self.en { en } else { zh }
    }
    fn colors(&self) -> Palette {
        Palette::new(self.dark)
    }
    fn scroll(&self) -> ScrollHandle {
        if self.content.virtualize {
            self.list.0.borrow().base_handle.clone()
        } else {
            self.panel.clone()
        }
    }
    fn go(&mut self, location: Location, cx: &mut Context<Self>) {
        let y = self.reading_offset();
        if let Some(map) = &self.content.graph {
            self.state.position.focus = Some(map.bookmark());
        } else if let Some(id) = location.route.item_id() {
            self.state.position.focus = Some(id.to_owned());
        }
        host::navigate(&location.path());
        self.state.open(location, y);
        self.load(cx);
    }
    fn reading_offset(&self) -> f32 {
        self.content.document.as_ref().map_or_else(
            || f32::from(self.scroll().offset().y),
            |state| state.logical_scroll_top().item_ix as f32,
        )
    }
    fn remember_view(&mut self) {
        if let Some(map) = &self.content.graph {
            self.map_viewport = Some(map.viewport());
            self.state.position.focus = Some(map.bookmark());
        }
        if !self.content.rows.is_empty() || self.content.virtualize {
            self.state.position.offset = self.reading_offset();
        }
    }
    fn render_page(&mut self) {
        self.content = match &self.state.result {
            Some(Ok(page)) => presentation::build(page, &self.state.position, self.en),
            _ => Content::default(),
        };
        if let Some(saved) = self.map_viewport.take()
            && !self.content.missing
            && let Some(map) = &mut self.content.graph
        {
            map.resume(saved);
        }
        self.locate = true;
    }
    fn load(&mut self, cx: &mut Context<Self>) {
        #[cfg(target_family = "wasm")]
        self.dismiss_private(cx);
        self.map_viewport = None;
        let loc = self.state.position.location.clone();
        self.placeholder(cx);
        if let Route::Search(q) | Route::Questions { q, .. } | Route::Practices { q, .. } =
            &loc.route
        {
            self.search.update(cx, |s, cx| {
                s.reset(q.clone());
                cx.notify();
            });
        }
        self.menu = false;
        if self.state.position.tab == 0
            && self
                .state
                .position
                .location
                .anchor
                .as_deref()
                .is_some_and(|a| a.starts_with("revision-"))
        {
            self.state.position.tab = 1;
        }
        self.refresh_public(cx);
    }
    // A background cursor update must invalidate withdrawn public sources even
    // while editing. It does not navigate or discard the user's private form.
    fn refresh_public(&mut self, cx: &mut Context<Self>) {
        let loc = self.state.position.location.clone();
        self.content = Content::default();
        let seq = self.state.invalidate();
        let net = self.transport.clone();
        self.active = Some(cx.spawn(async move |view, cx| {
            let result = net.page(loc.route).await;
            let _ = view.update(cx, |reader, cx| {
                if reader.state.complete(seq, result) {
                    reader.render_page();
                    cx.notify();
                }
            });
        }));
        cx.notify();
    }
    fn run(&mut self, cmd: Command, window: &mut Window, cx: &mut Context<Self>) {
        match cmd {
            #[cfg(not(target_family = "wasm"))]
            Command::Native(action) => self.native_edit(action, cx),
            #[cfg(target_family = "wasm")]
            Command::Member(action) => self.edit(action, cx),
            Command::Go(location) => self.go(location, cx),
            Command::Map(op) => self.map_action(op, cx),
            Command::Back => {
                if self.state.has_parent() {
                    if host::rollback() {
                        return;
                    }
                    self.state.back();
                    self.load(cx);
                } else {
                    self.go(Location::new(Route::Home), cx);
                }
            }
            Command::Refresh => {
                self.state.position.offset = self.reading_offset();
                self.remember_view();
                self.refresh_public(cx);
            }
            Command::Tab(tab) => {
                self.state.position.tab = tab;
                self.state.position.offset = 0.;
                if matches!(tab, 2 | 3) && self.content.graph.is_some() {
                    self.content.virtualize = tab == 3;
                    self.map_action(graph::Op::Locate, cx);
                } else {
                    self.render_page();
                }
            }
            Command::Open(path) => {
                if let Some(url) = self.transport.absolute(&path) {
                    host::open(cx, url);
                }
            }
            Command::Copy(text) => cx.write_to_clipboard(ClipboardItem::new_string(text)),
            Command::Menu => self.menu = !self.menu,
            Command::Search => {
                let text = self.search.read(cx).value.trim().to_owned();
                self.go(
                    Location::new(self.state.position.location.route.search(text)),
                    cx,
                );
            }
            Command::Language => {
                self.remember_view();
                self.en = !self.en;
                host::save_setting("symbia-lang", self.t("zh", "en"));
                self.placeholder(cx);
                self.render_page();
            }
            Command::Theme => {
                self.dark = !self.dark;
                host::save_setting("symbia-theme", if self.dark { "dark" } else { "light" });
            }
            Command::Motion => self.reduced = !self.reduced,
        }
        window.focus(&self.focus, cx);
        cx.notify();
    }
}

#[derive(Clone, Copy)]
struct Palette {
    page: Hsla,
    paper: Hsla,
    ink: Hsla,
    sub: Hsla,
    border: Hsla,
    accent: Hsla,
    tint: Hsla,
    warn: Hsla,
}
impl Palette {
    fn new(dark: bool) -> Self {
        let c = |a, b| rgb(if dark { b } else { a }).into();
        Self {
            page: c(0xf4f6f3, 0x151b1a),
            paper: c(0xffffff, 0x1f2826),
            ink: c(0x1b2b27, 0xe6efea),
            sub: c(0x586961, 0xabbfb7),
            border: c(0xdce4de, 0x384743),
            accent: c(0x00634c, 0x78dfba),
            tint: c(0xe1f2ea, 0x25493f),
            warn: c(0x964608, 0xffbc77),
        }
    }
}
impl Reader {
    fn active_tab(&self, cmd: &Command) -> bool {
        match cmd {
            Command::Tab(i) => self.state.position.tab == *i,
            Command::Go(Location {
                route: Route::Questions { status, .. },
                ..
            }) => {
                matches!(&self.state.position.location.route,Route::Questions {status:current,..} if status==current)
            }
            _ => false,
        }
    }
    fn button(
        &self,
        key: impl Into<SharedString>,
        label: impl Into<SharedString>,
        cmd: Command,
        cx: &mut Context<Self>,
    ) -> Stateful<Div> {
        let p = self.colors();
        let name = label.into();
        let selected = self.active_tab(&cmd);
        let handle = cx.weak_entity();
        let click = cmd.clone();
        let accessible = cmd.clone();
        div()
            .id(key.into())
            .focusable()
            .tab_stop(true)
            .role(Role::Button)
            .aria_label(name.clone())
            .px_3()
            .py_2()
            .rounded_md()
            .text_size(px(14.))
            .line_height(px(20.))
            .cursor_pointer()
            .bg(if selected { p.tint } else { p.paper })
            .text_color(if selected { p.accent } else { p.ink })
            .border_1()
            .border_color(if selected { p.accent } else { p.border })
            .hover(move |s| s.bg(p.tint).text_color(p.accent))
            .focus_visible(move |s| s.border_color(p.accent).bg(p.tint))
            .on_click(cx.listener(move |reader, _, window, cx| {
                cx.stop_propagation();
                reader.run(click.clone(), window, cx)
            }))
            .on_a11y_action(AccessibleAction::Click, move |_, window, cx| {
                let _ = handle.update(cx, |reader, cx| reader.run(accessible.clone(), window, cx));
            })
            .on_key_down(
                cx.listener(move |reader, event: &KeyDownEvent, window, cx| {
                    if matches!(event.keystroke.key.as_str(), "enter" | "space") {
                        cx.stop_propagation();
                        reader.run(cmd.clone(), window, cx);
                    }
                }),
            )
            .child(name)
    }
    fn navigation(&self, cx: &mut Context<Self>) -> Div {
        #[cfg(target_family = "wasm")]
        let (account, compose) = {
            use symbia_client::browser::Section;
            (
                Command::Member(member::Edit::Open(Section::Saved)),
                Command::Member(member::Edit::Open(Section::Compose)),
            )
        };
        #[cfg(not(target_family = "wasm"))]
        let (account, compose) = (
            if native::enabled() {
                Command::Native(native::Edit::Open)
            } else {
                Command::Open("/attempts".into())
            },
            Command::Open("/new".into()),
        );
        let p = self.colors();
        let mut nav = div().flex().flex_col().gap_1().w_full();
        for (idx, (label, cmd)) in [
            (self.t("社区首页", "Community"), Command::to(Route::Home)),
            (
                self.t("探索图谱", "Explore graph"),
                Command::to(Route::Explore {
                    center: None,
                    cursor: 0,
                }),
            ),
            (
                self.t("知识点", "Claims"),
                Command::to(Route::Knowledge { cursor: 0 }),
            ),
            (
                self.t("问题", "Questions"),
                Command::to(Route::Questions {
                    status: String::new(),
                    q: String::new(),
                    cursor: 0,
                }),
            ),
            (
                self.t("公开实践", "Practices"),
                Command::to(Route::Practices {
                    q: String::new(),
                    cursor: 0,
                }),
            ),
            (self.t("任务", "Tasks"), Command::to(Route::Tasks)),
            (self.t("个人空间", "Workspace"), account),
            (self.t("撰写", "Compose"), compose),
            #[cfg(target_family = "wasm")]
            (
                self.t("投稿待审箱", "Review proposals"),
                Command::Member(member::Edit::Tools(
                    symbia_client::browser::workspace::Area::Proposals(String::new()),
                )),
            ),
            #[cfg(not(target_family = "wasm"))]
            (
                self.t("投稿待审箱 ↗", "Review proposals ↗"),
                Command::Open("/proposals".into()),
            ),
            (
                self.t("设置 ↗", "Settings ↗"),
                Command::Open("/settings".into()),
            ),
            #[cfg(target_family = "wasm")]
            (
                self.t("连接 Agent ↗", "Connect an agent ↗"),
                Command::Open("/connect".into()),
            ),
            (self.t("English", "中文"), Command::Language),
            (
                if self.dark {
                    self.t("浅色", "Light")
                } else {
                    self.t("深色", "Dark")
                },
                Command::Theme,
            ),
            (
                if self.reduced {
                    self.t("启用动效", "Enable motion")
                } else {
                    self.t("减少动效", "Reduce motion")
                },
                Command::Motion,
            ),
        ]
        .into_iter()
        .enumerate()
        {
            let heading = match idx {
                0 => Some(self.t("发现", "DISCOVER")),
                2 => Some(self.t("资料库", "LIBRARY")),
                6 => Some(self.t("我的社区", "PERSONAL")),
                _ if matches!(&cmd, Command::Language) => Some(self.t("阅读设置", "DISPLAY")),
                _ => None,
            };
            if let Some(title) = heading {
                nav = nav.child(
                    div()
                        .pl_3()
                        .pt_2()
                        .text_size(px(12.))
                        .text_color(p.sub)
                        .child(title),
                );
            }
            let selected =
                matches!(&cmd,Command::Go(loc) if loc.route==self.state.position.location.route);
            nav = nav.child(
                self.button(format!("nav-{idx}"), label, cmd, cx)
                    .bg(if selected { p.tint } else { p.page })
                    .border_color(p.page)
                    .text_color(if selected { p.accent } else { p.ink })
                    .when(selected, |d| d.font_weight(FontWeight::BOLD)),
            );
        }
        nav
    }
    fn card(&self, index: usize, row: &Row, cx: &mut Context<Self>) -> AnyElement {
        let p = self.colors();
        let compact = self.content.virtualize;
        let selected = self.content.target == Some(index)
            || row
                .anchor
                .as_ref()
                .is_some_and(|a| Some(a) == self.state.position.focus.as_ref());
        let tint = match row.tone {
            Tone::Warning => p.warn,
            Tone::Progress => p.accent,
            _ => p.sub,
        };
        let title = div()
            .text_size(px(if row.tone == Tone::Heading { 23. } else { 18. }))
            .line_height(px(28.))
            .font_weight(FontWeight::SEMIBOLD)
            .when(compact, |s| s.truncate())
            .child(row.title.clone());
        let mut card = div()
            .id(index)
            .w_full()
            .flex_none()
            .flex()
            .flex_col()
            .gap_2()
            .px_4()
            .py_3()
            .rounded_lg()
            .bg(if selected { p.tint } else { p.paper })
            .border_1()
            .border_color(if selected { p.accent } else { p.border })
            .when(compact, |s| s.h(px(120.)).overflow_hidden())
            .when(!row.meta.is_empty(), |s| {
                s.child(
                    div()
                        .text_size(px(13.))
                        .line_height(px(18.))
                        .text_color(tint)
                        .truncate()
                        .child(row.meta.clone()),
                )
            })
            .child(title)
            .when(!row.body.is_empty(), |s| {
                s.child(
                    div()
                        .text_size(px(16.))
                        .line_height(px(27.))
                        .text_color(if compact { p.sub } else { p.ink })
                        .when(compact, |s| s.truncate())
                        .child(row.body.clone()),
                )
            });
        if let Some(cmd) = row.primary.clone() {
            let key = cmd.clone();
            let accessibility = cmd.clone();
            let view = cx.weak_entity();
            card = card
                .cursor_pointer()
                .focusable()
                .tab_stop(true)
                .role(Role::Link)
                .aria_label(SharedString::from(row.title.clone()))
                .focus_visible(move |s| s.border_color(p.accent).bg(p.tint))
                .hover(move |s| s.border_color(p.accent))
                .on_a11y_action(AccessibleAction::Click, move |_, window, cx| {
                    let _ = view.update(cx, |reader, cx| {
                        reader.run(accessibility.clone(), window, cx)
                    });
                })
                .on_key_down(
                    cx.listener(move |reader, event: &KeyDownEvent, window, cx| {
                        if event.keystroke.key == "enter" {
                            cx.stop_propagation();
                            reader.run(key.clone(), window, cx);
                        }
                    }),
                )
                .on_click(
                    cx.listener(move |reader, _, window, cx| reader.run(cmd.clone(), window, cx)),
                );
        } else {
            card = card
                .role(if row.tone == Tone::Heading {
                    Role::Heading
                } else {
                    Role::Article
                })
                .aria_label(SharedString::from(row.title.clone()));
        }
        if !row.links.is_empty() {
            let mut links = div().flex().flex_wrap().gap_2();
            for (i, (label, cmd)) in row.links.iter().enumerate() {
                links = links.child(self.button(
                    format!("link-{index}-{i}"),
                    label.clone(),
                    cmd.clone(),
                    cx,
                ));
            }
            card = card.child(links);
        }
        let map =
            self.state.position.tab == 1 && self.state.position.location.route.item_id().is_some();
        let last = index + 1 == self.content.rows.len();
        let link = canvas(
            |_, _, _| (),
            move |bounds, _, win, _| {
                let mut line = PathBuilder::stroke(px(1.5));
                let x = bounds.left() + px(10.);
                let y = bounds.top() + px(24.);
                line.move_to(point(x, bounds.top()));
                line.line_to(point(x, if last { y } else { bounds.bottom() }));
                line.move_to(point(x, y));
                line.line_to(point(bounds.right(), y));
                if let Ok(path) = line.build() {
                    win.paint_path(path, p.accent);
                }
                win.paint_quad(fill(
                    Bounds::new(point(x - px(3.), y - px(3.)), size(px(6.), px(6.))),
                    p.accent,
                ));
            },
        )
        .w(px(32.))
        .flex_none();
        div()
            .flex()
            .w_full()
            .flex_none()
            .when(map && index > 0, |s| s.child(link))
            .child(div().pb_2().w_full().min_w_0().child(card))
            .into_any_element()
    }
    fn page_view(&self, cx: &mut Context<Self>) -> AnyElement {
        if let Some(graph) = &self.content.graph {
            return self.graph_view(graph, cx);
        }
        if let Some(state) = &self.content.document {
            return list(
                state.clone(),
                cx.processor(|reader, i: usize, _, cx| {
                    reader
                        .content
                        .rows
                        .get(i)
                        .map(|row| reader.card(i, row, cx))
                        .unwrap_or_else(|| div().into_any_element())
                }),
            )
            .flex_1()
            .min_h_0()
            .into_any_element();
        }
        if self.content.virtualize && !self.content.rows.is_empty() {
            return uniform_list(
                "results",
                self.content.rows.len(),
                cx.processor(|reader, range: std::ops::Range<usize>, _, cx| {
                    #[cfg(all(feature = "graph-stress", not(target_family = "wasm")))]
                    graph::stress::mounted(range.clone());
                    range
                        .filter_map(|i| {
                            reader
                                .content
                                .rows
                                .get(i)
                                .map(|row| reader.card(i, row, cx))
                        })
                        .collect()
                }),
            )
            .track_scroll(&self.list)
            .flex_1()
            .min_h_0()
            .into_any_element();
        }
        let mut feed = div()
            .id("document")
            .flex_1()
            .min_h_0()
            .overflow_y_scroll()
            .track_scroll(&self.panel);
        if self.content.rows.is_empty() {
            let msg = match self.state.result {
                None => self.t("正在读取…", "Loading…"),
                Some(Ok(_)) => self.t("暂无公开内容", "No public items"),
                Some(Err(Failure::Unavailable)) => {
                    self.t("内容已撤回或暂不可用", "Unavailable or withdrawn")
                }
                Some(Err(Failure::RateLimit)) => self.t(
                    "请求过多，请稍候重试",
                    "Too many requests. Try again later.",
                ),
                Some(Err(Failure::Invalid)) => self.t("无法读取这个版本", "Unsupported response"),
                Some(Err(Failure::Network)) => self.t(
                    "未能连接社区，请重试",
                    "Could not reach this community. Retry.",
                ),
            };
            feed = feed.child(div().p_5().text_color(self.colors().sub).child(msg));
            if matches!(self.state.position.location.route, Route::Home)
                && matches!(&self.state.result,Some(Ok(Page::List(items))) if items.is_empty())
            {
                #[cfg(target_family = "wasm")]
                let compose =
                    Command::Member(member::Edit::Open(symbia_client::browser::Section::Compose));
                #[cfg(not(target_family = "wasm"))]
                let compose = Command::Open("/new".into());
                feed=feed.child(div().flex().flex_col().gap_3().p_5()
                    .child(self.t("使用 GitHub 注册或登录，写下第一篇帖子。公开内容将由社区 AI 分析，形成可追溯的知识图谱。", "Register or sign in with GitHub to write the first post. Community AI analyzes public contributions to build a sourced knowledge graph."))
                    .child(self.button("first-post", self.t("写第一篇帖子","Write the first post"),compose,cx)));
            }
        }
        for (i, row) in self.content.rows.iter().enumerate() {
            feed = feed.child(self.card(i, row, cx));
        }
        feed.into_any_element()
    }
    fn key(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        if self.content.graph.is_some()
            && !self.search.read(cx).focus.is_focused(window)
            && self.graph_key(event, cx)
        {
            cx.stop_propagation();
            return;
        }
        match event.keystroke.key.as_str() {
            "tab" if event.keystroke.modifiers.shift => window.focus_prev(cx),
            "tab" => window.focus_next(cx),
            "escape" if self.search.read(cx).focus.is_focused(window) => {
                window.focus(&self.focus, cx)
            }
            "escape" if self.menu => self.run(Command::Menu, window, cx),
            "escape" if self.state.has_parent() => self.run(Command::Back, window, cx),
            "/" if !self.search.read(cx).focus.is_focused(window) => {
                window.focus(&self.search.read(cx).focus.clone(), cx);
                window.prevent_default();
            }
            "k" if event.keystroke.modifiers.control || event.keystroke.modifiers.platform => {
                window.focus(&self.search.read(cx).focus.clone(), cx)
            }
            _ => return,
        }
        cx.stop_propagation();
    }
}

impl Render for Reader {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = self.colors();
        #[cfg(not(target_family = "wasm"))]
        if let Some(panel) = &self.native {
            return div()
                .id("native-workspace")
                .track_focus(&self.focus)
                .role(Role::Application)
                .aria_label("Symbia Desktop")
                .size_full()
                .bg(p.page)
                .text_color(p.ink)
                .text_size(px(15.))
                .line_height(px(24.))
                .on_key_down(cx.listener(|reader, event: &KeyDownEvent, window, cx| {
                    match event.keystroke.key.as_str() {
                        "escape" => {
                            reader.native_edit(native::Edit::Close, cx);
                            window.focus(&reader.focus, cx);
                        }
                        "tab" if event.keystroke.modifiers.shift => window.focus_prev(cx),
                        "tab" => window.focus_next(cx),
                        _ => return,
                    }
                    cx.stop_propagation();
                }))
                .child(self.native_view(panel, cx));
        }
        #[cfg(target_family = "wasm")]
        if let Some(panel) = &self.personal {
            return div()
                .id("personal")
                .track_focus(&self.focus)
                .role(Role::Application)
                .aria_label("Symbia")
                .on_key_down(cx.listener(|this, event: &KeyDownEvent, window, cx| {
                    if event.keystroke.key == "escape" {
                        this.dismiss_private(cx);
                        window.focus(&this.focus, cx);
                        cx.stop_propagation();
                    }
                    if event.keystroke.key == "tab" {
                        if event.keystroke.modifiers.shift {
                            window.focus_prev(cx);
                        } else {
                            window.focus_next(cx);
                        }
                        cx.stop_propagation();
                    }
                }))
                .size_full()
                .flex()
                .flex_col()
                .p_3()
                .bg(p.page)
                .text_color(p.ink)
                .font_family("Noto Sans SC Thin")
                .text_size(px(15.))
                .line_height(px(24.))
                .child(self.private_view(panel, cx));
        }
        let width = f32::from(window.viewport_size().width);
        let narrow = width < 810.;
        let wide = width >= 1120.;
        let title = self.t("共栖", "Symbia");
        if self.locate {
            self.locate = false;
            let token = self.state.generation();
            cx.on_next_frame(window, move |reader, _, cx| {
                if reader.state.generation() != token {
                    return;
                }
                if reader.content.document.is_some() {
                    return;
                }
                let scroll = reader.scroll();
                if let Some(i) = reader.content.target {
                    scroll.scroll_to_top_of_item(i);
                } else {
                    scroll.set_offset(point(px(0.), px(reader.state.position.offset)));
                }
                cx.notify();
            });
        }
        let mut header = div()
            .flex()
            .items_center()
            .gap_2()
            .w_full()
            .py_2()
            .px_3()
            .bg(p.paper)
            .border_b_1()
            .border_color(p.border)
            .when(narrow, |s| {
                s.child(self.button("menu", title, Command::Menu, cx))
            })
            .when(!narrow, |s| {
                s.child(
                    div()
                        .w(px(164.))
                        .pl_3()
                        .text_size(px(20.))
                        .font_weight(FontWeight::BOLD)
                        .text_color(p.accent)
                        .child(self.t("共栖  Symbia", "Symbia  共栖")),
                )
            });
        if self.state.has_parent()
            || matches!(
                self.state.position.location.route,
                Route::Item(_) | Route::Backlinks { .. } | Route::Answer(_) | Route::Practice(_)
            )
        {
            header = header.child(self.button("back", self.t("返回", "Back"), Command::Back, cx));
        }
        header = header
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .max_w(px(630.))
                    .child(self.search.clone()),
            )
            .child(self.button("search", self.t("搜索", "Go"), Command::Search, cx));
        if !narrow || width >= 480. {
            header = header.child(self.button(
                "refresh",
                self.t("刷新", "Reload"),
                Command::Refresh,
                cx,
            ));
        }
        let mut body = div()
            .flex()
            .flex_1()
            .min_h_0()
            .w_full()
            .justify_center()
            .gap_4()
            .p(if narrow { px(10.) } else { px(18.) });
        if !narrow || self.menu {
            body = body.child(
                div()
                    .id("navigation")
                    .w(if narrow {
                        px((width - 24.).max(160.))
                    } else {
                        px(166.)
                    })
                    .overflow_y_scroll()
                    .child(self.navigation(cx)),
            );
        }
        if !(self.menu && narrow) {
            let mut main = div()
                .flex()
                .flex_col()
                .flex_1()
                .min_w_0()
                .max_w(px(820.))
                .gap_3();
            let mut title = div().flex().items_center().justify_between().child(
                div()
                    .text_size(px(22.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(self.content.title.clone()),
            );
            if width < 480. {
                title = title.child(self.button(
                    "refresh",
                    self.t("刷新", "Reload"),
                    Command::Refresh,
                    cx,
                ));
            }
            main = main.child(title);
            if !self.content.tabs.is_empty() {
                let mut tabs = div().flex().flex_wrap().gap_1();
                for (i, (name, cmd)) in self.content.tabs.iter().enumerate() {
                    tabs = tabs.child(
                        self.button(format!("tab-{i}"), name.clone(), cmd.clone(), cx)
                            .when(!self.active_tab(cmd), |s| {
                                s.bg(p.page).border_color(p.page).text_color(p.sub)
                            }),
                    );
                }
                main = main.child(tabs);
            }
            if self.offline {
                main = main.child(div().text_color(p.warn).child(self.t(
                    "与社区断开，等待重新核对",
                    "Offline · waiting for revalidation",
                )));
            }
            if self.content.missing {
                main = main.child(div().text_color(p.warn).child(self.t(
                    "此来源或版本已不可见",
                    "This source or revision is unavailable",
                )));
            }
            let feed = self.page_view(cx);
            if !self.reduced
                && self.content.graph.is_none()
                && self.state.result.as_ref().is_some_and(|r| r.is_ok())
            {
                let generation = self.state.generation();
                main = main.child(
                    div()
                        .flex_1()
                        .min_h_0()
                        .flex()
                        .flex_col()
                        .child(feed)
                        .with_animation(
                            ("open", generation as usize),
                            Animation::new(Duration::from_millis(190)),
                            |s, k| s.opacity(0.6 + 0.4 * k),
                        ),
                );
            } else {
                main = main.child(feed);
            }
            body = body.child(main);
            if wide && !self.content.aside.is_empty() {
                let mut aside = div()
                    .id("aside")
                    .overflow_y_scroll()
                    .w(px(220.))
                    .flex()
                    .flex_col()
                    .gap_2()
                    .bg(p.paper)
                    .rounded_lg()
                    .border_1()
                    .border_color(p.border)
                    .self_start()
                    .p_3()
                    .child(
                        div()
                            .text_color(p.sub)
                            .child(self.t("继续阅读", "Read next")),
                    );
                for (i, (label, cmd)) in self.content.aside.iter().enumerate() {
                    aside = aside.child(
                        self.button(format!("related-{i}"), label.clone(), cmd.clone(), cx)
                            .border_color(p.paper)
                            .text_color(p.accent)
                            .px_0(),
                    );
                }
                body = body.child(aside);
            }
        }
        div()
            .id("reader")
            .track_focus(&self.focus)
            .role(Role::Application)
            .aria_label("Symbia")
            .on_key_down(cx.listener(Self::key))
            .size_full()
            .flex()
            .flex_col()
            .bg(p.page)
            .text_color(p.ink)
            .text_size(px(15.))
            .line_height(px(23.))
            .when(cfg!(target_family = "wasm"), |s| {
                s.font_family("Noto Sans SC Thin")
            })
            .when(cfg!(target_os = "windows"), |s| {
                s.font_family("Microsoft YaHei UI")
            })
            .child(header)
            .child(body)
    }
}
