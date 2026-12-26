use super::{Command, Id, Map, Op, Reader, Row, Time, Tone, XY, day, label, paint::Frame, short};
use gpui::{prelude::*, *};
use std::time::Duration;

impl Map {
    fn local(&self, point: Point<Pixels>) -> XY {
        let center = self.surface.get().center();
        ((point.x - center.x).into(), (point.y - center.y).into())
    }
    fn relation(&self, id: Id, en: bool) -> String {
        let edge = if id == self.selected {
            self.current_edge()
        } else {
            self.model.links[id]
                .iter()
                .map(|&i| &self.model.edges[i])
                .find(|e| self.layout.positions[e.other(id)].is_some())
        };
        let Some(e) = edge else {
            return label(en, "此范围内没有可见关系", "No visible link in this range").to_owned();
        };
        let name = short(&self.model.nodes[e.other(id)].title, 42);
        if id == e.from {
            format!("{} → {name}", e.why)
        } else {
            format!("{name} → {} · {}", label(en, "本条", "here"), e.why)
        }
    }
    pub(super) fn row(&self, slot: usize, en: bool) -> Option<Row> {
        let &id = self.layout.order.get(slot)?;
        let node = &self.model.nodes[id];
        let group = if id == 0 {
            label(en, "中心", "Center")
        } else {
            node.key.0.title(en)
        };
        Some(Row {
            title: node.title.clone(),
            meta: format!("{}   ·   {}   ·   {}", group, node.meta, day(node.at, en)),
            body: self.relation(id, en),
            tone: if node.warning {
                Tone::Warning
            } else if self.selected == id {
                Tone::Progress
            } else {
                Tone::Normal
            },
            primary: Some(Command::Map(Op::Pick(id))),
            ..Default::default()
        })
    }
}

impl Reader {
    pub(crate) fn map_action(&mut self, op: Op, cx: &mut Context<Self>) {
        let Some(map) = &mut self.content.graph else {
            return;
        };
        if let Some(location) = map.apply(op) {
            self.go(location, cx);
            return;
        }
        self.state.position.focus = Some(map.bookmark());
        self.content.missing = false;
        if self.state.position.tab == 3 {
            self.content.target = Some(map.slot());
            self.list.scroll_to_item(map.slot(), ScrollStrategy::Center);
        } else {
            self.content.target = None;
        }
        cx.notify();
    }
    pub(crate) fn graph_key(&mut self, e: &KeyDownEvent, cx: &mut Context<Self>) -> bool {
        let mods = e.keystroke.modifiers;
        if mods.control || mods.platform || mods.alt {
            return false;
        }
        let op = match e.keystroke.key.as_str() {
            "left" if mods.shift => Op::Pan((60., 0.)),
            "right" if mods.shift => Op::Pan((-60., 0.)),
            "up" if mods.shift => Op::Pan((0., 60.)),
            "down" if mods.shift => Op::Pan((0., -60.)),
            "left" => Op::Nearest((-1, 0)),
            "right" => Op::Nearest((1, 0)),
            "up" => Op::Nearest((0, -1)),
            "down" => Op::Nearest((0, 1)),
            "pagedown" | "j" => Op::Next(1),
            "pageup" | "k" => Op::Next(-1),
            "home" | "0" => Op::Home,
            "end" => Op::Pick(
                *self
                    .content
                    .graph
                    .as_ref()
                    .unwrap()
                    .layout
                    .order
                    .last()
                    .unwrap(),
            ),
            "enter" => Op::Open,
            "+" | "=" => Op::Zoom(1.25),
            "-" => Op::Zoom(0.8),
            "[" => Op::Earlier,
            "]" => Op::Later,
            "f" => Op::Filter,
            "r" => Op::NextLink,
            "g" => Op::Follow,
            "l" => Op::LowPower,
            _ => return false,
        };
        self.map_action(op, cx);
        true
    }
    pub(crate) fn graph_view(&self, map: &Map, cx: &mut Context<Self>) -> AnyElement {
        let p = self.colors();
        let en = self.en;
        let t = |zh, us| label(en, zh, us);
        let is_list = self.state.position.tab == 3;
        let selected = &map.model.nodes[map.selected];
        let date = match map.time {
            Time::Unknown => t("时间未知", "Undated").into(),
            Time::All => t("全部时间", "All dates").into(),
            Time::Until(i) => format!(
                "{} {} · {}/{}",
                t("截至", "Through"),
                day(Some(map.model.dates[i]), en),
                i + 1,
                map.model.dates.len()
            ),
        };
        let mut controls = div().flex().flex_wrap().gap_1();
        let mut buttons = vec![
            ("filter", format!("{} ↻", map.filter.name(en)), Op::Filter),
            ("earlier", t("较早", "Earlier").into(), Op::Earlier),
            ("all", date, Op::AllTime),
            ("later", t("较晚", "Later").into(), Op::Later),
        ];
        if map.model.nodes.iter().skip(1).any(|n| n.at.is_none()) {
            buttons.push(("unknown", t("未知", "Undated").into(), Op::Unknown));
        }
        if !is_list {
            buttons.extend([
                ("out", "−".into(), Op::Zoom(0.8)),
                (
                    "reset",
                    format!("{}%", (map.camera.scale * 100.).round()),
                    Op::Home,
                ),
                ("in", "+".into(), Op::Zoom(1.25)),
                (
                    "lite",
                    if map.low_power {
                        t("恢复细节", "Show details")
                    } else {
                        t("精简模式", "Lite mode")
                    }
                    .into(),
                    Op::LowPower,
                ),
            ]);
        }
        for (key, name, op) in buttons {
            let active = match op {
                Op::Filter => map.filter != super::Filter::All,
                Op::LowPower => map.low_power,
                Op::Unknown => map.time == Time::Unknown,
                Op::AllTime => map.time != Time::All,
                _ => false,
            };
            let button = self
                .button(format!("map-{key}"), name, Command::Map(op), cx)
                .px_2()
                .py_1()
                .when(active, |b| {
                    b.bg(p.tint).text_color(p.accent).border_color(p.accent)
                });
            controls = controls.child(match op {
                Op::Zoom(n) => button.aria_label(if n > 1. {
                    t("放大", "Zoom in")
                } else {
                    t("缩小", "Zoom out")
                }),
                Op::Home => button.aria_label(t("回到中心并重置缩放", "Reset zoom and center")),
                Op::AllTime => button.aria_label(t("清除时间筛选", "Clear date filter")),
                _ => button,
            });
        }
        let count = format!(
            "{}/{} · {}",
            map.slot() + 1,
            map.len(),
            if is_list {
                t(
                    "同组相邻 · 选择后查看关系",
                    "Grouped by type · Select to inspect",
                )
            } else {
                t(
                    "拖动平移 · 滚轮缩放 · 方向键选择 · 回车打开",
                    "Drag to pan · Wheel to zoom · Arrows select · Enter opens",
                )
            }
        );
        let mut main = div()
            .flex()
            .flex_col()
            .flex_1()
            .min_h_0()
            .min_w_0()
            .gap_2()
            .child(controls)
            .child(
                div()
                    .text_size(px(12.))
                    .line_height(px(18.))
                    .text_color(p.sub)
                    .child(count),
            );
        if is_list {
            main = main.child(
                uniform_list(
                    "map-list",
                    map.len(),
                    cx.processor(|reader, range: std::ops::Range<usize>, _, cx| {
                        range
                            .filter_map(|slot| {
                                let row = reader.content.graph.as_ref()?.row(slot, reader.en)?;
                                Some(reader.card(slot, &row, cx))
                            })
                            .collect()
                    }),
                )
                .track_scroll(&self.list)
                .flex_1()
                .min_h_0(),
            );
        } else {
            main = main.child(self.map_canvas(map, cx));
        }
        let info = format!(
            "{}   ·   {}   ·   {}",
            selected.meta,
            day(selected.at, en),
            selected.title
        );
        let relation = map.relation(map.selected, en);
        let actions = [
            ("prev", t("上一个", "Previous"), Op::Next(-1)),
            ("next", t("下一个", "Next"), Op::Next(1)),
            ("cycle", t("换条关系", "Next link"), Op::NextLink),
            ("follow", t("关联节点", "Follow link"), Op::Follow),
            ("open", t("打开来源", "Open"), Op::Open),
        ];
        let mut bar = div().flex().flex_wrap().items_center().gap_1();
        for (key, title, op) in actions {
            if matches!(op, Op::NextLink | Op::Follow) && map.current_edge().is_none() {
                continue;
            }
            if matches!(op, Op::NextLink) && map.model.links[map.selected].len() < 2 {
                continue;
            }
            bar = bar.child(
                self.button(format!("inspect-{key}"), title, Command::Map(op), cx)
                    .px_2()
                    .py_1()
                    .when(matches!(op, Op::Open), |s| {
                        s.bg(p.accent).text_color(p.paper)
                    }),
            );
        }
        let inspector = div()
            .id("map-inspector")
            .flex()
            .flex_col()
            .gap_1()
            .p_2()
            .rounded_lg()
            .bg(p.paper)
            .border_1()
            .border_color(p.border)
            .role(Role::Group)
            .aria_label(SharedString::from(format!("{info}. {relation}")))
            .child(
                div()
                    .text_size(px(14.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(if selected.warning { p.warn } else { p.ink })
                    .truncate()
                    .child(info),
            )
            .child(
                div()
                    .text_size(px(13.))
                    .text_color(p.sub)
                    .truncate()
                    .child(relation),
            )
            .child(bar);
        main.child(inspector).into_any_element()
    }
    fn map_canvas(&self, map: &Map, cx: &mut Context<Self>) -> AnyElement {
        let p = self.colors();
        let frame = Frame::new(map, p);
        let progress = frame.reveal.clone();
        let name = format!(
            "{} · {}",
            self.t("知识地图", "Knowledge map"),
            map.model.nodes[map.selected].title
        );
        let stage = div()
            .id("map-surface")
            .flex_1()
            .min_h_0()
            .w_full()
            .overflow_hidden()
            .bg(p.paper)
            .rounded_lg()
            .border_1()
            .border_color(p.border)
            .focusable()
            .tab_stop(true)
            .role(Role::Group)
            .aria_label(SharedString::from(name))
            .focus_visible(move |s| s.border_color(p.accent))
            .cursor(if map.drag.is_some() {
                CursorStyle::ClosedHand
            } else {
                CursorStyle::OpenHand
            })
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|reader, e: &MouseDownEvent, w, cx| {
                    let Some(map) = &mut reader.content.graph else {
                        return;
                    };
                    map.drag = Some((map.local(e.position), map.camera.pan, false));
                    w.focus(&reader.focus, cx);
                    cx.stop_propagation();
                    cx.notify();
                }),
            )
            .on_mouse_move(cx.listener(|reader, e: &MouseMoveEvent, _, cx| {
                let Some(map) = &mut reader.content.graph else {
                    return;
                };
                let Some((start, pan, moved)) = map.drag else {
                    return;
                };
                if !e.dragging() {
                    map.drag = None;
                    return;
                }
                let now = map.local(e.position);
                let delta = (now.0 - start.0, now.1 - start.1);
                if moved || delta.0.hypot(delta.1) > 3. {
                    map.camera.pan = (pan.0 + delta.0, pan.1 + delta.1);
                    map.drag = Some((start, pan, true));
                    cx.stop_propagation();
                    cx.notify();
                }
            }))
            .on_mouse_up_out(
                MouseButton::Left,
                cx.listener(|reader, _, _, cx| {
                    if let Some(map) = &mut reader.content.graph
                        && map.drag.take().is_some()
                    {
                        cx.notify();
                    }
                }),
            )
            .on_mouse_up(
                MouseButton::Left,
                cx.listener(|reader, e: &MouseUpEvent, _, cx| {
                    let Some(map) = &mut reader.content.graph else {
                        return;
                    };
                    if let Some((_, _, false)) = map.drag.take()
                        && let Some(id) = map.hit(map.local(e.position))
                    {
                        reader.map_action(Op::Pick(id), cx);
                        if e.click_count >= 2 {
                            reader.map_action(Op::Open, cx);
                        }
                    }
                    cx.notify();
                }),
            )
            .on_click(cx.listener(|reader, e: &ClickEvent, _, cx| {
                if matches!(e, ClickEvent::Touch(_))
                    && let Some(map) = &reader.content.graph
                    && let Some(id) = map.hit(map.local(e.position()))
                {
                    reader.map_action(Op::Pick(id), cx);
                }
            }))
            .on_scroll(cx.listener(|reader, e: &ScrollEvent, _, cx| {
                let Some(map) = &mut reader.content.graph else {
                    return;
                };
                let delta = e.delta.pixel_delta(px(28.));
                if e.source == ScrollSource::Touch
                    || e.modifiers.shift
                    || delta.x.abs() > delta.y.abs()
                {
                    map.camera.pan.0 += f32::from(delta.x);
                    map.camera.pan.1 += f32::from(delta.y);
                } else {
                    map.camera.zoom(
                        map.local(e.position),
                        (f32::from(delta.y) * 0.004).clamp(-0.65, 0.65).exp(),
                    );
                }
                cx.stop_propagation();
                cx.notify();
            }))
            .on_pinch(cx.listener(|reader, e: &PinchEvent, _, cx| {
                if let Some(map) = &mut reader.content.graph {
                    map.camera.zoom(map.local(e.position), 1. + e.delta);
                    cx.stop_propagation();
                    cx.notify();
                }
            }))
            .child(canvas(|_, _, _| (), move |b, _, w, cx| frame.paint(b, w, cx)).size_full());
        if self.reduced || map.low_power || !crate::host::visible() {
            stage.into_any_element()
        } else {
            stage
                .with_animation(
                    (
                        "map-link",
                        map.selected.wrapping_mul(1000003).wrapping_add(map.link),
                    ),
                    Animation::new(Duration::from_millis(260)),
                    move |s, k| {
                        progress.set(k);
                        s
                    },
                )
                .into_any_element()
        }
    }
}
