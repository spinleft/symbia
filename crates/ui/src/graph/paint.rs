use super::{CARD, Camera, Id, Layout, Map, Model, XY};
use crate::Palette;
use gpui::*;
use std::{cell::Cell, rc::Rc};

#[derive(Clone, Copy, Default)]
pub(super) struct Stats {
    pub nodes: usize,
    pub labels: usize,
    pub edges: usize,
}

// A frame holds the immutable current projection only. The spatial window
// is evaluated against the true layout bounds, including a resized window.
#[derive(Clone)]
pub(super) struct Frame {
    model: Rc<Model>,
    layout: Rc<Layout>,
    camera: Camera,
    selected: Id,
    relation: Option<(Id, Id)>,
    lite: bool,
    bounds: Rc<Cell<Bounds<Pixels>>>,
    stats: Rc<Cell<Stats>>,
    colors: Palette,
    pub reveal: Rc<Cell<f32>>,
}
impl Frame {
    pub fn new(map: &Map, colors: Palette) -> Self {
        Self {
            model: map.model.clone(),
            layout: map.layout.clone(),
            camera: map.camera,
            selected: map.selected,
            relation: map.current_edge().map(|e| (e.from, e.to)),
            lite: map.low_power,
            bounds: map.surface.clone(),
            stats: map.painted.clone(),
            colors,
            reveal: Rc::new(Cell::new(1.)),
        }
    }
    pub fn paint(self, b: Bounds<Pixels>, win: &mut Window, cx: &mut App) {
        self.bounds.set(b);
        if b.size.width <= px(0.) || b.size.height <= px(0.) {
            return;
        }
        let center = b.center();
        let loc = |id: Id| {
            let (x, y) = self.camera.screen(self.layout.point(id));
            (f32::from(center.x) + x, f32::from(center.y) + y)
        };
        let mut visible = self
            .layout
            .visible(self.camera, (b.size.width.into(), b.size.height.into()));
        let scale = self.camera.scale;
        let (width, height) = (CARD.0 * scale, CARD.1 * scale);
        let p = self.colors;
        let mut stats = Stats::default();
        let active = |id: Id| self.relation.is_some_and(|(a, b)| id == a || id == b);
        visible.sort_unstable_by_key(|&id| {
            let (x, y) = self.camera.screen(self.layout.point(id));
            (id != self.selected, !active(id), (x * x + y * y) as u64, id)
        });
        // Bound per-frame work even with thousands of incident edges or a
        // zoomed-out map. Preserve the selected edge at every detail level.
        let max_edges = if self.lite { 12 } else { 72 };
        for &id in &visible {
            if stats.edges >= max_edges {
                break;
            }
            for &link in &self.model.links[id] {
                let e = &self.model.edges[link];
                let other = e.other(id);
                if self.layout.positions[other].is_none() || self.relation == Some((e.from, e.to)) {
                    continue;
                }
                if id > other && visible.contains(&other) {
                    continue;
                }
                if !visible.contains(&other) && other != self.selected {
                    continue;
                }
                let emphasis = e.from == self.selected || e.to == self.selected;
                if self.lite && !emphasis {
                    continue;
                }
                let color = if self.model.nodes[e.from].warning {
                    p.warn
                } else if emphasis {
                    p.accent
                } else {
                    p.sub
                };
                arrow(
                    win,
                    loc(e.from),
                    loc(e.to),
                    scale,
                    color.opacity(if emphasis { 0.62 } else { 0.35 }),
                    1.4,
                );
                stats.edges += 1;
                if stats.edges >= max_edges {
                    break;
                }
            }
        }
        if let Some((from, to)) = self.relation
            && (visible.contains(&from) || visible.contains(&to))
        {
            arrow(
                win,
                loc(from),
                loc(to),
                scale,
                if self.model.nodes[from].warning {
                    p.warn
                } else {
                    p.accent
                },
                2.5,
            );
            let k = self.reveal.get();
            if k < 1. {
                let (ax, ay) = loc(from);
                let (bx, by) = loc(to);
                win.paint_quad(quad(
                    Bounds::new(
                        point(px(ax + (bx - ax) * k - 4.), px(ay + (by - ay) * k - 4.)),
                        size(px(8.), px(8.)),
                    ),
                    px(4.),
                    p.accent,
                    px(1.),
                    p.paper,
                    BorderStyle::default(),
                ));
            }
            stats.edges += 1;
        }
        for (index, &id) in visible.iter().enumerate() {
            stats.nodes += 1;
            let node = &self.model.nodes[id];
            let (x, y) = loc(id);
            let selected = id == self.selected;
            let color = if node.warning {
                p.warn
            } else if selected || active(id) {
                p.accent
            } else {
                p.sub
            };
            if scale < 0.45 || (index >= if self.lite { 8 } else { 42 } && !selected) {
                let r = if selected { 8. } else { 4. };
                win.paint_quad(quad(
                    Bounds::new(point(px(x - r), px(y - r)), size(px(2. * r), px(2. * r))),
                    px(r),
                    color,
                    px(1.),
                    p.paper,
                    BorderStyle::default(),
                ));
                continue;
            }
            stats.labels += 1;
            let rect = Bounds::new(
                point(px(x - width / 2.), px(y - height / 2.)),
                size(px(width), px(height)),
            );
            let border = if active(id) || selected || node.warning {
                color
            } else {
                p.border
            };
            win.paint_quad(quad(
                rect,
                px((8. * scale).min(12.)),
                if selected { p.tint } else { p.paper },
                px(if selected { 2.3 } else { 1.2 }),
                border,
                BorderStyle::default(),
            ));
            let pad = px(10. * scale);
            let left = rect.left() + pad;
            let available = rect.size.width - 2. * pad;
            let style = win.text_style().font();
            if scale >= 0.71 {
                line(
                    win,
                    cx,
                    &node.meta,
                    style.clone(),
                    color,
                    point(left, rect.top() + px(5. * scale)),
                    available,
                    px((12. * scale).clamp(10., 17.)),
                    px(21. * scale),
                );
            }
            let mut font = style;
            font.weight = FontWeight::SEMIBOLD;
            let top = if scale >= 0.71 {
                rect.top() + px(27. * scale)
            } else {
                rect.top() + px(8. * scale)
            };
            line(
                win,
                cx,
                &node.title,
                font,
                p.ink,
                point(left, top),
                available,
                px((15. * scale).clamp(11., 22.)),
                px(if scale >= 0.71 {
                    29. * scale
                } else {
                    47. * scale
                }),
            );
        }
        self.stats.set(stats);
    }
}

#[allow(clippy::too_many_arguments)]
fn line(
    win: &mut Window,
    cx: &mut App,
    s: &str,
    font: Font,
    color: Hsla,
    origin: Point<Pixels>,
    width: Pixels,
    font_size: Pixels,
    height: Pixels,
) {
    let shape = |text: SharedString| {
        let run = TextRun {
            len: text.len(),
            font: font.clone(),
            color,
            background_color: None,
            underline: None,
            strikethrough: None,
        };
        win.text_system().shape_line(text, font_size, &[run], None)
    };
    let clean = s.replace(['\r', '\n'], " ");
    let mut text = shape(clean.clone().into());
    if text.width > width
        && let Some(end) = text.index_for_x((width - font_size).max(px(0.)))
    {
        text = shape(format!("{}…", clean.get(..end).unwrap_or_default()).into());
    }
    let _ = text.paint(origin, height, TextAlign::Left, None, win, cx);
}

// Direction is from the citing record towards its target. Stop at each
// card boundary so the arrow head remains visible below the node fill.
fn arrow(win: &mut Window, from: XY, to: XY, scale: f32, color: Hsla, weight: f32) {
    let (dx, dy) = (to.0 - from.0, to.1 - from.1);
    let distance = dx.hypot(dy);
    if distance < 1. {
        return;
    }
    let (ux, uy) = (dx / distance, dy / distance);
    let stop = if scale < 0.45 {
        8.
    } else {
        (CARD.0 / (2. * ux.abs())).min(CARD.1 / (2. * uy.abs())) * scale + 1.
    };
    let start = (from.0 + stop * ux, from.1 + stop * uy);
    let end = (to.0 - stop * ux, to.1 - stop * uy);
    let a = (9. * scale).clamp(4., 12.);
    let mut line = PathBuilder::stroke(px(weight));
    line.move_to(point(px(start.0), px(start.1)));
    line.line_to(point(px(end.0), px(end.1)));
    for sign in [-1., 1.] {
        line.move_to(point(px(end.0), px(end.1)));
        line.line_to(point(
            px(end.0 - ux * a - sign * uy * a * 0.55),
            px(end.1 - uy * a + sign * ux * a * 0.55),
        ));
    }
    if let Ok(path) = line.build() {
        win.paint_path(path, color);
    }
}
