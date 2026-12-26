//! Search and multi-line editing. Platform IMEs address UTF-16 code units,
//! GPUI shapes UTF-8, and keyboard movement follows extended grapheme clusters.
use gpui::{prelude::*, *};
use std::ops::Range;
use unicode_segmentation::UnicodeSegmentation;

pub struct Submit(pub String);
type Snapshot = (String, Range<usize>, bool);
pub struct Search {
    pub focus: FocusHandle,
    pub value: String,
    pub limit: usize,
    pub placeholder: String,
    selection: Range<usize>,
    reversed: bool,
    marked: Option<Range<usize>>,
    previous: Vec<Snapshot>,
    future: Vec<Snapshot>,
    layout: Option<Layout>,
    rows: usize,
    dragging: bool,
}

struct Layout {
    paragraphs: Vec<WrappedLine>,
    origin: Point<Pixels>,
    height: Pixels,
}
impl Layout {
    fn position(&self, mut i: usize) -> Point<Pixels> {
        let mut top = self.origin;
        for line in &self.paragraphs {
            if i <= line.len() {
                return top + line.position_for_index(i, self.height).unwrap_or_default();
            }
            i -= line.len() + 1;
            top.y += line.size(self.height).height;
        }
        top
    }
    fn hit(&self, point: Point<Pixels>) -> usize {
        let mut local = point - self.origin;
        let mut start = 0;
        for line in &self.paragraphs {
            let h = line.size(self.height).height;
            if local.y < h {
                local.y = local.y.max(px(0.));
                return start
                    + line
                        .closest_index_for_position(local, self.height)
                        .unwrap_or_else(|i| i);
            }
            local.y -= h;
            start += line.len() + 1;
        }
        start.saturating_sub(1)
    }
}
impl EventEmitter<Submit> for Search {}
fn byte_at(s: &str, n: usize) -> usize {
    let mut pos = 0;
    for (i, c) in s.char_indices() {
        pos += c.len_utf16();
        if pos > n {
            return i;
        }
    }
    s.len()
}
fn adjacent(s: &str, pos: usize, right: bool) -> usize {
    if right {
        pos + s[pos..].graphemes(true).next().map_or(0, str::len)
    } else {
        s[..pos]
            .grapheme_indices(true)
            .next_back()
            .map_or(0, |(i, _)| i)
    }
}
fn normalize(value: &str, multiline: bool) -> String {
    let text = value.replace("\r\n", "\n").replace('\r', "\n");
    if multiline {
        text
    } else {
        text.replace('\n', " ")
    }
}
impl Search {
    pub fn new(cx: &mut Context<Self>) -> Self {
        Self {
            focus: cx.focus_handle().tab_stop(true),
            value: String::new(),
            limit: 240,
            selection: 0..0,
            reversed: false,
            marked: None,
            previous: vec![],
            future: vec![],
            placeholder: "搜索社区".into(),
            layout: None,
            rows: 1,
            dragging: false,
        }
    }
    fn multiline(&self) -> bool {
        self.limit > 240
    }
    pub fn reset(&mut self, s: String) {
        self.value = normalize(&s, self.multiline());
        self.select(self.value.len(), false);
        self.marked = None;
        self.previous.clear();
        self.future.clear();
        self.layout = None;
        self.rows = 1;
        self.dragging = false;
    }
    fn bytes(&self, r: Range<usize>) -> Range<usize> {
        byte_at(&self.value, r.start.min(r.end))..byte_at(&self.value, r.start.max(r.end))
    }
    fn utf16(&self, r: Range<usize>) -> Range<usize> {
        self.value[..r.start].encode_utf16().count()..self.value[..r.end].encode_utf16().count()
    }
    fn head(&self) -> usize {
        if self.reversed {
            self.selection.start
        } else {
            self.selection.end
        }
    }
    fn select(&mut self, pos: usize, extend: bool) {
        let anchor = if !extend {
            pos
        } else if self.reversed {
            self.selection.end
        } else {
            self.selection.start
        };
        self.reversed = pos < anchor;
        self.selection = pos.min(anchor)..pos.max(anchor);
    }
    fn snapshot(&self) -> Snapshot {
        (self.value.clone(), self.selection.clone(), self.reversed)
    }
    fn restore(&mut self, redo: bool) {
        let from = if redo {
            &mut self.future
        } else {
            &mut self.previous
        };
        if let Some(old) = from.pop() {
            let current = self.snapshot();
            if redo {
                self.previous.push(current)
            } else {
                self.future.push(current)
            }
            (self.value, self.selection, self.reversed) = old;
            self.layout = None;
        }
    }
    fn edit(&mut self, r: Option<Range<usize>>, value: &str, mark: bool) {
        let span = r
            .map(|range| self.bytes(range))
            .or_else(|| self.marked.clone())
            .unwrap_or_else(|| self.selection.clone());
        let text = normalize(value, self.multiline());
        let size = self.value.encode_utf16().count()
            - self.value[span.clone()].encode_utf16().count()
            + text.encode_utf16().count();
        if size > self.limit || (text.is_empty() && span.is_empty()) {
            return;
        }
        if self.marked.is_none() {
            if self.previous.len() >= 50 {
                self.previous.remove(0);
            }
            self.previous.push(self.snapshot());
            self.future.clear();
        }
        let end = span.start + text.len();
        self.marked = (mark && end > span.start).then_some(span.start..end);
        self.value.replace_range(span, &text);
        self.select(end, false);
        self.layout = None;
    }
    fn key(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        if self.marked.is_some() {
            if matches!(event.keystroke.key.as_str(), "enter" | "escape" | "tab") {
                cx.stop_propagation();
            }
            return;
        }
        let mods = event.keystroke.modifiers;
        let ctrl = mods.control || mods.platform;
        let head = self.head();
        let end = self.value.len();
        let key = event.keystroke.key.as_str();
        match key {
            "enter" if self.multiline() => self.edit(None, "\n", false),
            "enter" => cx.emit(Submit(self.value.trim().to_owned())),
            "a" if ctrl => {
                self.selection = 0..end;
                self.reversed = false;
            }
            "c" | "x" if ctrl => {
                if !self.selection.is_empty() {
                    cx.write_to_clipboard(ClipboardItem::new_string(
                        self.value[self.selection.clone()].to_owned(),
                    ));
                    if key == "x" {
                        self.edit(None, "", false);
                    }
                }
            }
            "v" if ctrl => {
                if let Some(t) = cx.read_from_clipboard().and_then(|item| item.text()) {
                    self.edit(None, &t, false);
                }
            }
            "z" | "y" if ctrl => self.restore(key == "y" || mods.shift),
            "home" | "end" => {
                let pos = match key {
                    "home" if ctrl => 0,
                    "home" => self.value[..head].rfind('\n').map_or(0, |i| i + 1),
                    _ if ctrl => end,
                    _ => self.value[head..].find('\n').map_or(end, |i| head + i),
                };
                self.select(pos, mods.shift);
            }
            "up" | "down" if self.multiline() => {
                if let Some(l) = &self.layout {
                    let mut p = l.position(head);
                    p.y += l.height * if key == "up" { -0.5 } else { 1.5 };
                    let pos = if p.y < l.origin.y { 0 } else { l.hit(p) };
                    self.select(pos.min(end), mods.shift);
                }
            }
            "left" | "right" => {
                let right = key == "right";
                let pos = if mods.shift || self.selection.is_empty() {
                    adjacent(&self.value, head, right)
                } else if right {
                    self.selection.end
                } else {
                    self.selection.start
                };
                self.select(pos, mods.shift);
            }
            "backspace" | "delete" => {
                if self.selection.is_empty() {
                    self.select(adjacent(&self.value, head, key == "delete"), true);
                }
                self.edit(None, "", false);
            }
            _ => return,
        }
        cx.stop_propagation();
        window.notify_text_input_changed(&self.focus);
        cx.notify();
    }
    fn pointer(&mut self, pt: Point<Pixels>, extend: bool, w: &mut Window, cx: &mut Context<Self>) {
        if self.marked.is_some() {
            return;
        }
        if let Some(l) = &self.layout {
            let pos = l.hit(pt).min(self.value.len());
            self.select(pos, extend);
            w.notify_text_selection_changed(&self.focus);
            cx.notify();
        }
    }
    fn paint(&mut self, b: Bounds<Pixels>, w: &mut Window, cx: &mut Context<Self>) {
        w.handle_input(&self.focus, ElementInputHandler::new(b, cx.entity()), cx);
        let empty = self.value.is_empty();
        let focused = self.focus.is_focused(w);
        let multi = self.multiline();
        let label: SharedString = if empty {
            &self.placeholder
        } else {
            &self.value
        }
        .clone()
        .into();
        let style = w.text_style();
        let run = TextRun {
            len: label.len(),
            font: style.font(),
            color: if empty {
                rgb(0x73877e).into()
            } else {
                style.color
            },
            background_color: None,
            underline: None,
            strikethrough: None,
        };
        let mut runs = vec![];
        let span = self.marked.as_ref().unwrap_or(&self.selection);
        if focused && !empty && !span.is_empty() {
            runs.push(TextRun {
                len: span.start,
                ..run.clone()
            });
            runs.push(TextRun {
                len: span.len(),
                background_color: Some(rgba(0x26b88649).into()),
                underline: self.marked.as_ref().map(|_| UnderlineStyle {
                    thickness: px(1.),
                    color: Some(rgb(0x26b886).into()),
                    wavy: false,
                }),
                ..run.clone()
            });
            runs.push(TextRun {
                len: label.len() - span.end,
                ..run
            });
        } else {
            runs.push(run);
        }
        let width = multi.then_some((b.size.width - px(2.)).max(px(1.)));
        let Ok(lines) = w
            .text_system()
            .shape_text(label, px(15.), &runs, width, None)
        else {
            return;
        };
        let height = px(24.);
        let mut l = Layout {
            paragraphs: lines.into_vec(),
            origin: b.origin,
            height,
        };
        let rows = if multi && !empty {
            l.paragraphs
                .iter()
                .map(|line| 1 + line.wrap_boundaries().len())
                .sum::<usize>()
                .clamp(1, 6)
        } else {
            1
        };
        if rows != self.rows {
            self.rows = rows;
            // Painting occurs after layout. Request a fresh frame even if the
            // user pauses here, so the next click targets the new field height.
            let editor = cx.weak_entity();
            w.on_next_frame(move |_, cx| {
                let _ = editor.update(cx, |_, cx| cx.notify());
            });
        }
        let cursor = l.position(self.head());
        l.origin.x -= (cursor.x - b.right() + px(2.)).max(px(0.));
        let min_scroll = (cursor.y + height - b.bottom()).max(px(0.));
        let old_scroll = self
            .layout
            .as_ref()
            .map_or(px(0.), |l| (b.top() - l.origin.y).max(px(0.)));
        l.origin.y -= old_scroll
            .min((cursor.y - b.top()).max(px(0.)))
            .max(min_scroll);
        let mut p = l.origin;
        for line in &l.paragraphs {
            let h = line.size(height).height;
            if p.y + h > b.top() && p.y < b.bottom() {
                let _ = line.paint_background(p, height, TextAlign::Left, None, w, cx);
                let _ = line.paint(p, height, TextAlign::Left, None, w, cx);
            }
            p.y += h;
        }
        if focused && (self.selection.is_empty() || self.marked.is_some()) {
            w.paint_quad(fill(
                Bounds::new(l.position(self.head()), size(px(1.5), height)),
                rgb(0x26b886),
            ));
        }
        self.layout = Some(l);
    }
}
impl EntityInputHandler for Search {
    fn text_for_range(
        &mut self,
        r: Range<usize>,
        actual: &mut Option<Range<usize>>,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<String> {
        let bytes = self.bytes(r);
        *actual = Some(self.utf16(bytes.clone()));
        Some(self.value[bytes].to_owned())
    }
    fn selected_text_range(
        &mut self,
        _: bool,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<UTF16Selection> {
        Some(UTF16Selection {
            range: self.utf16(self.selection.clone()),
            reversed: self.reversed,
        })
    }
    fn text_length_utf16(&mut self, _: &mut Window, _: &mut Context<Self>) -> Option<usize> {
        Some(self.value.encode_utf16().count())
    }
    fn set_selected_text_range(
        &mut self,
        r: Range<usize>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.selection = self.bytes(r.clone());
        self.reversed = r.start > r.end;
        window.notify_text_selection_changed(&self.focus);
        cx.notify();
    }
    fn marked_text_range(&self, _: &mut Window, _: &mut Context<Self>) -> Option<Range<usize>> {
        self.marked.clone().map(|r| self.utf16(r))
    }
    fn unmark_text(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.marked = None;
        window.notify_text_input_changed(&self.focus);
        cx.notify();
    }
    fn replace_text_in_range(
        &mut self,
        r: Option<Range<usize>>,
        s: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.edit(r, s, false);
        window.notify_text_input_changed(&self.focus);
        cx.notify();
    }
    fn replace_and_mark_text_in_range(
        &mut self,
        r: Option<Range<usize>>,
        s: &str,
        selection: Option<Range<usize>>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.edit(r, s, true);
        if let (Some(mark), Some(span)) = (&self.marked, selection) {
            let part = &self.value[mark.clone()];
            self.reversed = span.start > span.end;
            self.selection = mark.start + byte_at(part, span.start.min(span.end))
                ..mark.start + byte_at(part, span.start.max(span.end));
        }
        window.notify_text_input_changed(&self.focus);
        cx.notify();
    }
    fn bounds_for_range(
        &mut self,
        r: Range<usize>,
        _: Bounds<Pixels>,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<Bounds<Pixels>> {
        let span = self.bytes(r);
        let l = self.layout.as_ref()?;
        let start = l.position(span.start);
        let end = l.position(span.end);
        Some(Bounds::new(
            start,
            size((end.x - start.x).max(px(1.)), l.height),
        ))
    }
    fn character_index_for_point(
        &mut self,
        pt: Point<Pixels>,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<usize> {
        let i = self.layout.as_ref()?.hit(pt).min(self.value.len());
        Some(self.utf16(i..i).start)
    }
}
impl Render for Search {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let entity = cx.entity();
        div()
            .id("query")
            .role(if self.multiline() {
                Role::MultilineTextInput
            } else if self.limit == 240 {
                Role::SearchInput
            } else {
                Role::TextInput
            })
            .aria_label(SharedString::from(self.placeholder.clone()))
            .aria_value(SharedString::from(self.value.clone()))
            .track_focus(&self.focus)
            .cursor(CursorStyle::IBeam)
            .w_full()
            .h(px(36.) + px(24.) * (self.rows - 1))
            .flex_none()
            .border_1()
            .border_color(rgb(0x91a19a))
            .focus(|s| s.border_color(rgb(0x269673)))
            .rounded_md()
            .px_2()
            .py_1()
            .overflow_hidden()
            .on_key_down(cx.listener(Self::key))
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|this, event: &MouseDownEvent, w, cx| {
                    w.focus(&this.focus, cx);
                    w.request_virtual_keyboard();
                    this.dragging = true;
                    this.pointer(event.position, event.modifiers.shift, w, cx);
                }),
            )
            .on_mouse_move(cx.listener(|this, event: &MouseMoveEvent, w, cx| {
                if this.dragging && event.pressed_button == Some(MouseButton::Left) {
                    this.pointer(event.position, true, w, cx);
                } else {
                    this.dragging = false;
                }
            }))
            .on_mouse_up(
                MouseButton::Left,
                cx.listener(|this, _, _, _| this.dragging = false),
            )
            .child(
                canvas(
                    |_, _, _| (),
                    move |b, _, w, cx| entity.update(cx, |s, cx| s.paint(b, w, cx)),
                )
                .size_full(),
            )
    }
}

#[cfg(test)]
mod tests {
    use super::{adjacent, byte_at, normalize};
    #[test]
    fn normalize_platform_line_breaks() {
        assert_eq!(normalize("a\r\nb\rc\nd", true), "a\nb\nc\nd");
        assert_eq!(normalize("a\r\nb\rc\nd", false), "a b c d");
    }
    #[test]
    fn keyboard_moves_by_whole_grapheme() {
        let s = "e\u{301}👩‍💻\n汉";
        let indices = [0, 3, 14, 15, 18];
        for pair in indices.windows(2) {
            assert_eq!(adjacent(s, pair[0], true), pair[1]);
            assert_eq!(adjacent(s, pair[1], false), pair[0]);
        }
    }
    #[test]
    fn surrogate_pairs_are_not_split() {
        let text = "a中🎞#";
        assert_eq!(
            (0..=6).map(|i| byte_at(text, i)).collect::<Vec<_>>(),
            vec![0, 1, 4, 4, 8, 9, 9]
        );
    }
}
