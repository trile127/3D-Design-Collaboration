use super::{Editor, model::*};
use gpui::{prelude::*, *};

pub const BG: u32 = 0x181a21;
pub const TEXT: u32 = 0xe9eaf3;
const SOFT: u32 = 0xa0a6bb;
const EDGE: u32 = 0x30333e;
const SELECT: u32 = 0x393456;
const ACCENT: u32 = 0xb5a3ff;
const BRAND: u32 = 0x7856ec;
const GREEN: u32 = 0x63dbac;

fn hex(value: &str) -> u32 {
    u32::from_str_radix(value.trim_start_matches('#'), 16).unwrap_or(ACCENT)
}
fn box_at(x: f32, y: f32, w: f32, h: f32) -> Div {
    div().absolute().left(px(x)).top(px(y)).w(px(w)).h(px(h))
}
fn row(x: f32, y: f32, w: f32, h: f32) -> Div {
    box_at(x, y, w, h).flex().items_center().gap(px(7.))
}
fn block(x: f32, y: f32, w: f32, h: f32) -> Div {
    box_at(x, y, w, h).bg(rgb(BG)).border_color(rgb(EDGE))
}
fn rule(y: f32, w: f32) -> Div {
    box_at(0., y, w, 1.).bg(rgb(EDGE))
}
fn dot(c: u32, s: f32) -> Div {
    div().size(px(s)).rounded_full().bg(rgb(c)).flex_none()
}
fn strong() -> FontWeight {
    FontWeight::SEMIBOLD
}
fn caption(x: f32, y: f32, w: f32, s: impl Into<String>) -> Div {
    row(x, y, w, 20.)
        .text_size(px(11.))
        .font_weight(strong())
        .text_color(rgb(SOFT))
        .child(s.into())
}
fn icon(name: &str, size: f32, tint: u32) -> Svg {
    let path = match name {
        "logo" => "M12 2L21 7V17L12 22L3 17V7ZM3 7L12 12L21 7M12 12V22M7.5 4.5L16.5 9.5V14",
        "plus" => "M12 4V20M4 12H20",
        "arrow" => "M7 10L12 15L17 10",
        "down" => "M12 3V16M7 11L12 16L17 11M4 17V21H20V17",
        "upload" => "M12 16V3M7 8L12 3L17 8M4 17V21H20V17",
        "play" => "M7 4L21 12L7 20Z",
        "undo" => "M8 4L3 9L8 14M3 9H14Q21 9 21 16V19",
        "redo" => "M16 4L21 9L16 14M21 9H10Q3 9 3 16V19",
        "history" => "M3 11A9 9 0 1 1 5 18M3 5V11H8M12 7V13L16 15",
        "share" => {
            "M3 21V19Q3 14 9 14Q15 14 15 19V21M5 7A4 4 0 1 1 13 7A4 4 0 1 1 5 7M19 7V13M16 10H22"
        }
        "move" => "M2 12H22M12 2V22M5 9L2 12L5 15M19 9L22 12L19 15M9 5L12 2L15 5M9 19L12 22L15 19",
        "rotate" => "M4 11A8 8 0 1 1 6 18M4 5V11H10",
        "scale" => "M5 11V5H11M13 19H19V13M5 5L19 19M4 16V20H8M16 4H20V8",
        "pointer" => "M5 3L20 11L13 13L11 21Z",
        "frame" => "M3 9V3H9M15 3H21V9M3 15V21H9M15 21H21V15M10 12H14M12 10V14",
        "grid" => "M4 4H20V20H4ZM12 4V20M4 12H20",
        "snap" => "M4 4V13A8 8 0 0 0 20 13V4H15V13A3 3 0 0 1 9 13V4ZM4 8H9M15 8H20",
        "folder" => "M3 6H10L12 8H21V19H3Z",
        "open" => "M5 9L12 16L19 9",
        "closed" => "M9 5L16 12L9 19",
        "eye" => "M2 12Q12 -2 22 12Q12 26 2 12ZM9 12A3 3 0 1 1 15 12A3 3 0 1 1 9 12",
        "hidden" => "M4 4L20 20M2 12Q12 -2 22 12Q12 26 2 12Z",
        "copy" => "M8 8H20V21H8ZM4 16V3H15",
        "delete" => "M3 6H21M9 6V3H15V6M5 6L7 21H17L19 6M10 10V17M14 10V17",
        "edit" => "M4 16L17 3L21 7L8 20L3 21ZM14 6L18 10",
        "help" => "M3 12A9 9 0 1 0 21 12A9 9 0 1 0 3 12M9 9Q10 5 14 7Q17 10 13 12L12 14M12 17V17.3",
        "agent" => "M4 8H20V20H4ZM12 4V8M9 12V14M15 12V14M2 12V16M22 12V16",
        "sphere" => "M3 12A9 9 0 1 0 21 12A9 9 0 1 0 3 12M12 3Q2 12 12 21Q22 12 12 3M3 12H21",
        "cone" | "tree" => "M12 3L3 18Q12 23 21 18ZM3 18Q12 14 21 18",
        "layers" => "M12 3L22 8L12 13L2 8ZM2 12L12 17L22 12M2 16L12 21L22 16",
        "inspector" => "M3 7H21M3 17H21M9 4V10M15 14V20",
        _ => "M12 2L21 7V17L12 22L3 17V7ZM3 7L12 12L21 7M12 12V22",
    };
    let stroke = if name == "logo" { 2.05 } else { 1.75 };
    let svg_data = format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24"><path d="{path}" fill="none" stroke="black" stroke-width="{stroke}" stroke-linejoin="round" stroke-linecap="round"/></svg>"#
    );
    svg()
        .data(svg_data.as_bytes())
        .size(px(size))
        .flex_none()
        .text_color(rgb(tint))
}
fn click(el: Div, key: impl Into<String>, cx: &Context<Editor>) -> Div {
    let key = key.into();
    el.cursor_pointer()
        .hover(|s| s.bg(rgb(0x343746)))
        .on_mouse_down(
            MouseButton::Left,
            cx.listener(move |ui, _, _, cx| {
                cx.stop_propagation();
                ui.command(&key);
                cx.notify();
            }),
        )
}
fn button(
    x: f32,
    y: f32,
    w: f32,
    icon_name: &str,
    label: &str,
    key: &str,
    active: bool,
    cx: &Context<Editor>,
) -> Div {
    let mut el = row(x, y, w, 32.)
        .justify_center()
        .rounded(px(6.))
        .font_weight(strong());
    if active {
        el = el.bg(rgb(SELECT)).text_color(rgb(ACCENT));
    }
    if !icon_name.is_empty() {
        el = el.child(icon(icon_name, 17., if active { ACCENT } else { TEXT }));
    }
    if !label.is_empty() {
        el = el.child(label.to_owned());
    }
    click(el, key, cx)
}
impl Editor {
    pub fn header(&self, cx: &Context<Self>) -> Div {
        let m = &self.model;
        let w = self.width;
        let small = w < 760.;
        let full_title = w >= 800.;
        let mut bar = block(0., 0., w, 56.).border_b_1().bg(rgb(0x14161d)).child(
            row(15., 10., 35., 35.)
                .bg(rgb(BRAND))
                .rounded(px(9.))
                .justify_center()
                .child(icon("logo", 26., 0xffffff)),
        );
        if !small {
            bar = bar
                .child(
                    row(60., 9., if full_title { 218. } else { 96. }, 36.)
                        .font_weight(strong())
                        .text_size(px(17.))
                        .child(if full_title {
                            "3D-Design-Collaboration"
                        } else {
                            "3D Design"
                        }),
                )
                .child(box_at(if full_title { 273. } else { 152. }, 17., 1., 22.).bg(rgb(EDGE)));
        }
        let (x, width) = if small {
            (55., (w - 235.).clamp(70., 174.))
        } else {
            (if full_title { 283. } else { 162. }, 166.)
        };
        bar = bar.child(click(
            row(x, 11., width, 34.)
                .px_2()
                .rounded_md()
                .font_weight(strong())
                .text_size(px(14.))
                .child(div().truncate().child(m.title.clone()))
                .child(icon("arrow", 15., SOFT)),
            "scenes",
            cx,
        ));
        if w >= 960. {
            bar = bar.child(
                row(460., 11., 164., 34.)
                    .text_color(rgb(SOFT))
                    .text_size(px(12.))
                    .child(dot(
                        if m.status == "Synced" {
                            GREEN
                        } else {
                            0xffbb63
                        },
                        7.,
                    ))
                    .child(m.status.clone()),
            );
        }
        if !small {
            for (i, p) in m
                .peers
                .iter()
                .take(if w > 1050. { 5 } else { 2 })
                .enumerate()
            {
                let mut el = row(w - 306. - i as f32 * 26., 13., 30., 30.)
                    .rounded_full()
                    .border_2()
                    .border_color(rgb(BG))
                    .bg(rgb(hex(&p.color)))
                    .justify_center()
                    .font_weight(strong());
                if p.role == "agent" {
                    el = el.child(icon("agent", 17., TEXT));
                } else {
                    el = el.child(p.name.chars().take(1).collect::<String>().to_uppercase());
                }
                bar = bar.child(click(el, if i == 0 { "profile" } else { "share" }, cx));
            }
        }
        let share_w = if small { 36. } else { 85. };
        let export_w = if small { 38. } else { 98. };
        bar = bar
            .child(
                button(
                    w - export_w - 15.,
                    12.,
                    export_w,
                    "down",
                    if small { "" } else { "Export" },
                    "export",
                    false,
                    cx,
                )
                .bg(rgb(BRAND)),
            )
            .child(
                button(
                    w - export_w - share_w - 24.,
                    12.,
                    share_w,
                    "share",
                    if small { "" } else { "Share" },
                    "share",
                    false,
                    cx,
                )
                .border_1()
                .border_color(rgb(0x414552)),
            )
            .child(button(
                w - export_w - share_w - 68.,
                12.,
                36.,
                "history",
                "",
                "history",
                false,
                cx,
            ));
        if small {
            bar = bar.child(button(
                w - export_w - share_w - 106.,
                12.,
                34.,
                "agent",
                "",
                "agent",
                false,
                cx,
            ));
        }
        bar
    }

    pub fn toolbar(&self, cx: &Context<Self>) -> Div {
        let m = &self.model;
        let w = self.width;
        let compact = w < 900.;
        let mut bar = block(0., 56., w, 44.).border_b_1().bg(rgb(0x1e202a));
        let mut x = 10.;
        if compact {
            for name in ["layers", "inspector"] {
                bar = bar.child(button(x, 6., 32., name, "", name, false, cx));
                x += 34.;
            }
        }
        let add_w = if compact { 32. } else { 86. };
        bar = bar.child(
            button(
                x,
                6.,
                add_w,
                "plus",
                if compact { "" } else { "Add" },
                "add",
                false,
                cx,
            )
            .bg(rgb(0x303342)),
        );
        x += add_w + 7.;
        if w >= 480. {
            for (key, enabled) in [("undo", m.undo), ("redo", m.redo)] {
                bar = bar.child(
                    button(x, 6., 32., key, "", key, false, cx).opacity(if enabled {
                        1.
                    } else {
                        0.4
                    }),
                );
                x += 34.;
            }
        }
        if !compact {
            x = 235.;
        }
        for (key, name, label) in [
            ("select", "pointer", ""),
            ("translate", "move", "Move"),
            ("rotate", "rotate", "Rotate"),
            ("scale", "scale", "Scale"),
        ] {
            let bw = if compact || label.is_empty() {
                34.
            } else {
                89.
            };
            bar = bar.child(button(
                x,
                6.,
                bw,
                name,
                if compact { "" } else { label },
                key,
                m.tool == key,
                cx,
            ));
            x += bw + 4.;
        }
        for (key, on) in [
            ("snap", m.snap),
            ("grid", m.grid),
            ("frame", false),
            ("wire", m.wire),
        ] {
            if x + 36. > w - 35. {
                break;
            }
            bar = bar.child(button(x, 6., 34., key, "", key, on, cx));
            x += 36.;
        }
        if w > 1120. {
            bar = bar.child(
                button(
                    w - 390.,
                    6.,
                    145.,
                    "box",
                    "Open in Blender",
                    "blender",
                    false,
                    cx,
                )
                .border_1()
                .border_color(rgb(0x454859)),
            );
        }
        if !compact {
            bar = bar
                .child(
                    button(w - 239., 6., 109., "agent", "AI agents", "agent", false, cx)
                        .text_color(rgb(ACCENT)),
                )
                .child(button(
                    w - 121.,
                    6.,
                    80.,
                    "upload",
                    "Import",
                    "import",
                    false,
                    cx,
                ));
        }
        bar.child(button(w - 39., 6., 32., "help", "", "help", false, cx))
    }

    pub fn hierarchy(&mut self, cx: &Context<Self>, w: f32, h: f32) -> Div {
        let m = &self.model;
        let activity = if h > 535. { 149. } else { 0. };
        let available = ((h - 46. - activity) / 28.).max(1.) as usize;
        let rows = m.rows(&self.collapsed);
        let max = rows.len().saturating_sub(available);
        self.scroll = self.scroll.min(max);
        let mut left = block(0., 100., w, h)
            .border_r_1()
            .overflow_hidden()
            .child(
                row(16., 10., 169., 24.)
                    .font_weight(strong())
                    .child(icon("layers", 16., SOFT))
                    .child("Scene")
                    .child(
                        div()
                            .text_size(px(11.))
                            .text_color(rgb(SOFT))
                            .child(m.items.len().to_string()),
                    ),
            )
            .child(button(w - 41., 6., 32., "plus", "", "add", false, cx))
            .child(rule(43., w))
            .on_scroll(cx.listener(move |b, e: &ScrollEvent, _, cx| {
                let dy: f32 = e.delta.pixel_delta(px(26.)).y.into();
                let lines = (dy.abs() / 28.).ceil().max(1.) as usize;
                b.scroll = if dy < 0. {
                    (b.scroll + lines).min(max)
                } else {
                    b.scroll.saturating_sub(lines)
                };
                cx.notify()
            }));
        for (i, entry) in rows.iter().skip(self.scroll).take(available).enumerate() {
            let y = 46. + i as f32 * 28.;
            match entry {
                Row::Group(name) => {
                    let closed = self.collapsed.iter().any(|g| g == name);
                    left = left.child(click(
                        row(6., y, w - 14., 27.)
                            .px_1()
                            .rounded_md()
                            .font_weight(strong())
                            .child(icon(if closed { "closed" } else { "open" }, 13., SOFT))
                            .child(icon("folder", 16., SOFT))
                            .child(name.to_string()),
                        format!("group:{name}"),
                        cx,
                    ));
                }
                Row::Item(o) => {
                    let mut el = row(6., y, w - 14., 27.).pl(px(32.)).rounded(px(5.));
                    if m.selected == o.id {
                        el = el.bg(rgb(SELECT)).text_color(rgb(0xe4dbff));
                    }
                    if o.hidden {
                        el = el.opacity(0.55);
                    }
                    el = el
                        .child(icon(&o.kind, 15., hex(&o.color)))
                        .child(div().w(px(114.)).truncate().child(o.name.clone()));
                    if let Some(p) = m.peers.iter().skip(1).find(|p| p.selection == o.id) {
                        el = el.child(dot(hex(&p.color), 6.));
                    }
                    left = left
                        .child(click(el, format!("select:{}", o.id), cx))
                        .child(click(
                            row(w - 37., y, 28., 27.)
                                .justify_center()
                                .rounded_md()
                                .child(icon(if o.hidden { "hidden" } else { "eye" }, 14., SOFT)),
                            format!("hide:{}", o.id),
                            cx,
                        ));
                }
            }
        }
        if max > 0 {
            let travel = h - activity - 88.;
            left = left.child(
                box_at(
                    w - 5.,
                    47. + travel * self.scroll as f32 / max as f32,
                    3.,
                    38.,
                )
                .bg(rgb(0x50556a))
                .rounded_full(),
            );
        }
        if activity > 0. {
            let y = h - activity;
            left = left
                .child(rule(y, w))
                .child(caption(16., y + 12., 160., "LIVE ACTIVITY"))
                .child(button(
                    w - 44.,
                    y + 6.,
                    32.,
                    "history",
                    "",
                    "history",
                    false,
                    cx,
                ));
            for (i, line) in m.log.iter().take(4).enumerate() {
                left = left.child(
                    row(16., y + 40. + i as f32 * 25., w - 30., 22.)
                        .text_size(px(12.))
                        .text_color(rgb(SOFT))
                        .child(dot(if i == 0 { GREEN } else { 0x666a7c }, 5.))
                        .child(div().truncate().child(line.clone())),
                );
            }
        }
        left
    }

    pub fn inspector(&self, cx: &Context<Self>, w: f32, h: f32) -> Div {
        let mut p = block(self.width - w, 100., w, h)
            .border_l_1()
            .overflow_hidden()
            .child(
                row(16., 9., 212., 26.)
                    .font_weight(strong())
                    .child(icon("inspector", 16., SOFT))
                    .child("Inspector"),
            )
            .child(rule(43., w));
        let Some(o) = self.model.selected() else {
            return p
                .child(
                    row(18., 75., 220., 25.)
                        .text_color(rgb(SOFT))
                        .child("Select an object to edit it."),
                )
                .child(
                    button(16., 112., 172., "plus", "Add object", "add", false, cx).bg(rgb(SELECT)),
                );
        };
        p = p
            .child(click(
                row(15., 57., w - 30., 34.)
                    .px_2()
                    .bg(rgb(0x252833))
                    .rounded(px(6.))
                    .font_weight(strong())
                    .child(icon(&o.kind, 17., hex(&o.color)))
                    .child(div().flex_1().truncate().child(o.name.clone()))
                    .child(icon("edit", 14., SOFT)),
                "rename",
                cx,
            ))
            .child(caption(16., 107., 160., "TRANSFORM"))
            .child(button(w - 45., 100., 30., "rotate", "", "reset", false, cx));
        for (i, (name, values)) in [
            ("Position", o.position),
            ("Rotation", o.rotation),
            ("Scale", o.scale),
        ]
        .into_iter()
        .enumerate()
        {
            let y = 137. + i as f32 * 65.;
            p = p.child(
                row(16., y, 190., 18.)
                    .text_color(rgb(0xc3c7d6))
                    .text_size(px(12.))
                    .child(name),
            );
            for (j, (axis, c)) in [("X", 0xff808e), ("Y", 0x72dba7), ("Z", 0x78acff)]
                .into_iter()
                .enumerate()
            {
                p = p.child(click(
                    row(15. + j as f32 * 76., y + 22., 70., 29.)
                        .bg(rgb(0x262933))
                        .rounded(px(5.))
                        .justify_center()
                        .text_size(px(12.))
                        .child(div().font_weight(strong()).text_color(rgb(c)).child(axis))
                        .child(format!("{:.2}", values[j])),
                    format!("number:{}:{j}", name.to_lowercase()),
                    cx,
                ));
            }
        }
        p = p
            .child(rule(337., w))
            .child(caption(16., 349., 185., "MATERIAL"))
            .child(click(
                row(16., 378., w - 32., 32.)
                    .rounded_md()
                    .bg(rgb(0x262933))
                    .px_2()
                    .child(dot(hex(&o.color), 17.))
                    .child(o.color.to_uppercase())
                    .child(div().flex_1())
                    .child(icon("edit", 14., SOFT)),
                "color",
                cx,
            ));
        for (i, c) in [
            0xef704b, 0xf2b346, 0x44b597, 0x4684e0, 0x966af1, 0x304259, 0xece9d9,
        ]
        .into_iter()
        .enumerate()
        {
            p = p.child(click(
                box_at(17. + 32. * i as f32, 421., 24., 24.)
                    .bg(rgb(c))
                    .rounded(px(6.)),
                format!("paint:#{c:06x}"),
                cx,
            ));
        }
        for (i, (key, val)) in [("Roughness", o.roughness), ("Metalness", o.metalness)]
            .into_iter()
            .enumerate()
        {
            let y = 459. + i as f32 * 37.;
            p = p.child(click(
                row(14., y, w - 28., 32.)
                    .px_1()
                    .rounded_md()
                    .text_size(px(12.))
                    .text_color(rgb(0xc5cada))
                    .child(div().w(px(76.)).child(key))
                    .child(
                        div()
                            .w(px(84.))
                            .h(px(5.))
                            .rounded_full()
                            .bg(rgb(0x383c4e))
                            .child(
                                div()
                                    .w(px(84. * val))
                                    .h(px(5.))
                                    .bg(rgb(0x9f87ff))
                                    .rounded_full(),
                            ),
                    )
                    .child(format!("{val:.2}")),
                format!("number:{}", key.to_lowercase()),
                cx,
            ));
        }
        if h >= 594. {
            p = p
                .child(rule(541., w))
                .child(
                    button(14., 555., 142., "copy", "Duplicate", "duplicate", false, cx)
                        .bg(rgb(0x292d39)),
                )
                .child(
                    button(164., 555., 71., "delete", "", "delete", false, cx).bg(rgb(0x36282f)),
                );
        }
        p
    }
    pub fn footer(&self) -> Div {
        let m = &self.model;
        let mut f = block(0., self.height - 26., self.width, 26.)
            .border_t_1()
            .text_size(px(11.))
            .text_color(rgb(SOFT))
            .child(
                row(14., 1., 210., 24.)
                    .child(dot(if m.review { 0xffbd65 } else { GREEN }, 6.))
                    .child(format!(
                        "{} online    /    Revision {}",
                        m.peers.len(),
                        m.revision
                    )),
            );
        if self.width > 800. {
            f=f.child(row(239.,1.,570.,24.).child(if m.review{"Review mode    •    Return to live to make changes"}else{"Drag to orbit     /     Right-drag to pan     /     Scroll to zoom     /     F to frame"}));
        }
        f.child(
            row(self.width - 160., 1., 145., 24.)
                .justify_end()
                .child(if self.width < 960. {
                    m.status.clone()
                } else {
                    "3D STUDIO    /    v0.4".into()
                }),
        )
    }
}
