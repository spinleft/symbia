//! Optional native benchmark. Use real GPUI layout/paint and uniform_list
//! callbacks inside a hidden window. No fixture routes exist in release apps.
use super::{Op, Reader, fixtures};
use gpui::{prelude::*, *};
use std::{
    cell::Cell,
    ops::Range,
    rc::Rc,
    time::{Duration, Instant},
};
use symbia_client::{Endpoint, Location, Page, Position, Route};

thread_local! {
    static LAST_RANGE: Cell<(usize,usize)>=const{Cell::new((0,0))};
    static SYNTHETIC: Cell<bool>=const{Cell::new(false)};
}
pub(crate) fn synthetic() -> bool {
    SYNTHETIC.get()
}
pub(crate) fn mounted(range: Range<usize>) {
    LAST_RANGE.set((range.start, range.end));
}

fn draw(w: &mut Window, cx: &mut App) -> u128 {
    let now = Instant::now();
    w.refresh();
    w.draw(cx).clear(cx);
    now.elapsed().as_micros()
}
fn summary(tag: &str, samples: &mut [u128]) {
    samples.sort_unstable();
    println!(
        "{} n={} p50_us={} p95_us={} max_us={}",
        tag,
        samples.len(),
        samples[(samples.len() * 50).div_ceil(100) - 1],
        samples[(samples.len() * 95).div_ceil(100) - 1],
        samples.last().unwrap()
    );
}
fn show(r: &mut Reader, page: Page, tab: usize) {
    let route = match &page {
        Page::List(_) => Route::Home,
        Page::Item(d) => Route::Item(d.item.id.clone()),
        _ => unreachable!(),
    };
    let seq = r.state.invalidate();
    r.state.position = Position::at(Location::new(route));
    r.state.position.tab = tab;
    assert!(r.state.complete(seq, Ok(page)));
    r.render_page();
    r.locate = false;
}

fn exercise(entity: &Entity<Reader>, w: &mut Window, cx: &mut App, cycles: usize) {
    let mut graph_layout = Vec::new();
    let mut graph_draw = Vec::new();
    let mut lite_draw = Vec::new();
    let mut list_layout = Vec::new();
    let mut list_draw = Vec::new();
    let mut ranges = Vec::new();
    let mut retired = Vec::new();
    let mut reported = false;
    println!(
        "GPUI viewport={:?} scale={}",
        w.viewport_size(),
        w.scale_factor()
    );
    if let Some(gpu) = w.gpu_specs() {
        println!("GPUI renderer={gpu:?}");
    }
    entity.update(cx, |r, _| {
        r.active = None;
        r.reduced = true;
    });
    for cycle in 0..cycles {
        let page = Page::Item(Box::new(fixtures::detail(1_000)));
        let start = Instant::now();
        entity.update(cx, |r, _| {
            show(r, page, 2);
            let map = r.content.graph.as_mut().unwrap();
            map.low_power = false;
            assert_eq!(map.len(), 1000);
            assert_eq!(map.model.edges.len(), 999);
            retired.push(Rc::downgrade(&map.model));
        });
        graph_layout.push(start.elapsed().as_micros());
        graph_draw.push(draw(w, cx));
        let map = entity.read(cx).content.graph.as_ref().unwrap();
        let stats = map.painted.get();
        assert!(stats.nodes > 0 && stats.nodes < map.len());
        if !reported {
            println!(
                "map size={:?} visible={} labels={} edges={}",
                map.surface.get().size,
                stats.nodes,
                stats.labels,
                stats.edges
            );
        }
        let id = 1 + (cycle * 811 + 998) % 999;
        entity.update(cx, |r, _| {
            let m = r.content.graph.as_mut().unwrap();
            m.apply(Op::Pick(id));
            assert_eq!(m.hit((0., 0.)), Some(id));
            assert_eq!(
                m.row(m.slot(), false).unwrap().title,
                m.model.nodes[id].title
            );
            m.apply(Op::Zoom(0.35));
        });
        graph_draw.push(draw(w, cx));
        let stats = entity
            .read(cx)
            .content
            .graph
            .as_ref()
            .unwrap()
            .painted
            .get();
        if !reported {
            println!(
                "map at 35% visible={} labels={} edges={}",
                stats.nodes, stats.labels, stats.edges
            );
        }
        entity.update(cx, |r, _| {
            let m = r.content.graph.as_mut().unwrap();
            m.low_power = true;
            m.apply(Op::Zoom(2.));
        });
        lite_draw.push(draw(w, cx));
        let stats = entity
            .read(cx)
            .content
            .graph
            .as_ref()
            .unwrap()
            .painted
            .get();
        assert!(stats.labels <= 8 && stats.edges <= 13);
        if !reported {
            println!(
                "lite at 70% visible={} labels={} edges={}",
                stats.nodes, stats.labels, stats.edges
            );
            reported = true;
        }

        let list = Page::List((0..10_000).map(fixtures::entry).collect());
        let start = Instant::now();
        entity.update(cx, |r, _| {
            show(r, list, 2);
            assert_eq!(r.content.rows.len(), 10000);
        });
        list_layout.push(start.elapsed().as_micros());
        let i = [0, 4_999, 9_999][cycle % 3];
        entity
            .read(cx)
            .list
            .scroll_to_item(i, ScrollStrategy::Center);
        LAST_RANGE.set((0, 0));
        list_draw.push(draw(w, cx));
        let (first, last) = LAST_RANGE.get();
        assert!(
            first <= i && i < last,
            "requested row {i} not mounted in {first}..{last}"
        );
        assert!(last - first < 40);
        ranges.push(last - first);

        // Release model data and render a clean replacement. GPUI can hold
        // callbacks for one preceding frame. Ensure none retain the prior graph.
        entity.update(cx, |r, _| {
            r.state.invalidate();
            r.content = Default::default();
        });
        draw(w, cx);
        draw(w, cx);
        assert_eq!(retired.iter().filter(|w| w.strong_count() != 0).count(), 0);
    }
    println!(
        "cycles={cycles} retained_graphs=0 visible_rows={}..{}",
        ranges.iter().min().unwrap(),
        ranges.iter().max().unwrap()
    );
    for (name, values) in [
        ("map_build", graph_layout.as_mut_slice()),
        ("map_draw", graph_draw.as_mut_slice()),
        ("lite_draw", lite_draw.as_mut_slice()),
        ("list_projection", list_layout.as_mut_slice()),
        ("list_draw", list_draw.as_mut_slice()),
    ] {
        summary(name, values);
    }
}

fn motion_frame(phase: usize, n: usize, e: &Entity<Reader>, w: &mut Window, cx: &mut App) {
    if n == 0 {
        e.update(cx, |r, cx| {
            if phase == 0 {
                show(r, Page::List((0..10000).map(fixtures::entry).collect()), 2)
            } else {
                show(r, Page::Item(Box::new(fixtures::detail(1000))), 2)
            }
            w.focus(&r.focus, cx);
        });
        draw(w, cx);
    }
    match phase {
        0 => {
            let y = (n % 2400) as f32 * 96.;
            e.read(cx)
                .list
                .0
                .borrow()
                .base_handle
                .set_offset(point(px(0.), px(-y)));
        }
        1 => {
            let key = if n % 120 < 60 {
                "shift-left"
            } else {
                "shift-right"
            };
            assert!(w.dispatch_keystroke(Keystroke::parse(key).unwrap(), cx));
            e.update(cx, |r, cx| {
                r.map_action(Op::Zoom(if n % 120 < 60 { 0.987 } else { 1. / 0.987 }), cx)
            });
        }
        _ => {
            if n % 12 == 0 {
                assert!(w.dispatch_keystroke(Keystroke::parse("end").unwrap(), cx));
                let g = e.read(cx).content.graph.as_ref().unwrap();
                assert_eq!(g.slot(), 999);
                assert_eq!(g.hit((0., 0.)), Some(g.selected));
            } else if n % 12 == 10 {
                e.update(cx, |r, _| {
                    let g = r.content.graph.as_mut().unwrap();
                    let loc = g.apply(Op::Open).unwrap();
                    assert!(loc.anchor.as_deref().unwrap().starts_with("e-"));
                    r.state.position.focus = Some(g.bookmark());
                    r.state.open(loc, 0.);
                    let seq = r.state.generation();
                    r.state
                        .complete(seq, Ok(Page::Item(Box::new(fixtures::detail(1000)))));
                    r.render_page();
                    r.locate = false;
                    if let Some(i) = r.content.target {
                        r.panel.scroll_to_top_of_item(i);
                    }
                });
            } else if n % 12 == 11 {
                e.update(cx, |r, _| {
                    r.state.back();
                    let key = r.state.position.focus.clone().unwrap();
                    r.state.complete(
                        r.state.generation(),
                        Ok(Page::Item(Box::new(fixtures::detail(1000)))),
                    );
                    r.render_page();
                    r.locate = false;
                    assert_eq!(r.content.graph.as_ref().unwrap().bookmark(), key);
                });
            } else {
                assert!(w.dispatch_keystroke(Keystroke::parse("k").unwrap(), cx));
            }
        }
    }
    draw(w, cx);
    if phase == 2 && n % 12 == 10 {
        let content = &e.read(cx).content;
        let row = content.target.expect("missing anchor");
        let state = content.document.as_ref().expect("missing variable list");
        assert!(
            state
                .bounds_for_item(row)
                .is_some_and(|b| b.intersects(&state.viewport_bounds()))
        );
    }
    if phase == 0 {
        let (first, last) = LAST_RANGE.get();
        assert!(last > first && last - first < 40);
        if n == 200 {
            assert!(first > 50, "scroll failed");
        }
    }
}

pub fn graph_stress(app: Application, readback: Option<fn(&Window) -> u64>) {
    let dims = if std::env::args().any(|a| a == "--small") {
        (800., 600.)
    } else {
        (1280., 900.)
    };
    let complete = Rc::new(Cell::new(false));
    let done = complete.clone();
    app.with_quit_mode(QuitMode::LastWindowClosed)
        .run(move |cx| {
            let bounds = Bounds::centered(None, size(px(dims.0), px(dims.1)), cx);
            let opening = cx.open_window(
                WindowOptions {
                    window_bounds: Some(WindowBounds::Windowed(bounds)),
                    focus: false,
                    show: false,
                    ..Default::default()
                },
                move |w, cx| {
                    SYNTHETIC.set(true);
                    let (api, location) = Endpoint::parse("http://127.0.0.1:0/").unwrap();
                    let reader = cx.new(|cx| Reader::new(api, location, w, cx));
                    let entity = reader.clone();
                    // Hidden Win32 windows may receive their first WM_SIZE after
                    // creation. Wait for a real viewport before measuring layout.
                    let handle = w.window_handle();
                    w.resize(size(px(dims.0), px(dims.1)));
                    cx.spawn(async move |cx| {
                        cx.background_executor()
                            .timer(Duration::from_millis(300))
                            .await;
                        handle
                            .update(cx, |_, w, cx| exercise(&entity, w, cx, 50))
                            .unwrap();
                        let selection = std::env::args().any(|a| a == "--selection");
                        let precise = std::env::args().any(|a| a == "--precise");
                        if selection || precise || std::env::args().any(|a| a == "--motion") {
                            println!("clock={} hz=60 readback={}", if precise { "thread_sleep" } else { "gpui_timer" }, readback.is_some());
                            for (phase, name) in ["scroll", "pan_zoom", "selection_return"]
                                .into_iter()
                                .enumerate()
                                .skip(if selection { 2 } else { 0 })
                            {
                                let start = Instant::now();
                                let step = Duration::from_nanos(16_666_667);
                                let mut target = start;
                                let mut last = None;
                                let mut gaps = vec![];
                                let mut events = vec![];
                                let mut lateness = vec![];
                                let mut scene_times = vec![];
                                let mut previous_pixels = None;
                                let mut changes = 0;
                                let mut over_budget = 0;
                                let mut missed = 0;
                                while start.elapsed() < Duration::from_secs(30) {
                                    let input = Instant::now();
                                    lateness.push(input.saturating_duration_since(target).as_micros());
                                    handle
                                        .update(cx, |_, w, cx| {
                                            motion_frame(phase, events.len(), &entity, w, cx);
                                            if let Some(pixels) = readback {
                                                scene_times.push(input.elapsed().as_micros());
                                                let sample = pixels(w);
                                                if previous_pixels.replace(sample).is_some_and(|p| p != sample) {
                                                    changes += 1;
                                                }
                                            }
                                        })
                                        .unwrap();
                                    let now = Instant::now();
                                    events.push(now.duration_since(input).as_micros());
                                    if let Some(prev) = last {
                                        let gap = now.duration_since(prev);
                                        gaps.push(gap.as_micros());
                                        over_budget += usize::from(gap > Duration::from_millis(20));
                                    }
                                    last = Some(now);
                                    target += step;
                                    while target <= now {
                                        missed += 1;
                                        target += step;
                                    }
                                    if precise {
                                        // Sleep off the event loop. Recompute the time left once
                                        // scheduled so dispatch delay doesn't shift the deadline.
                                        cx.background_executor().spawn(async move {
                                            if let Some(left) = target.checked_duration_since(Instant::now()) {
                                                std::thread::sleep(left);
                                            }
                                        }).await;
                                    } else {
                                        cx.background_executor()
                                            .timer(target.saturating_duration_since(Instant::now()))
                                            .await;
                                    }
                                }
                                println!(
                                    "phase={name} elapsed_ms={} missed_slots={missed} gaps_over_20ms={over_budget}",
                                    start.elapsed().as_millis()
                                );
                                summary("interval", &mut gaps);
                                summary("dispatch_late", &mut lateness);
                                if readback.is_some() {
                                    assert!(changes > 0, "no visual changes during {name}");
                                    println!("changed_pixel_samples={changes}");
                                    summary("input_to_scene", &mut scene_times);
                                    summary("input_to_readback", &mut events);
                                } else {
                                    summary("input_to_draw", &mut events);
                                }
                            }
                        }
                        let _ = handle.update(cx, move |_, w, _| {
                            done.set(true);
                            w.remove_window();
                        });
                    })
                    .detach();
                    reader
                },
            );
            cx.spawn(async move |cx| {
                if opening.await.is_err() {
                    cx.update(|cx| cx.quit());
                }
                cx.background_executor()
                    .timer(Duration::from_secs(150))
                    .await;
                cx.update(|cx| cx.quit());
            })
            .detach();
        });
    assert!(complete.get(), "GPUI stress run failed");
}
