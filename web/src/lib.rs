//! GPUI owns the editor shell, toolbar, outliner, inspector and responsive layout.
//! WebGL is a separate drawing surface positioned in the center of that layout.
mod controls;
mod model;
use controls::*;
use gpui::{prelude::*, *};
use model::*;
use std::{borrow::Cow, cell::RefCell};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace=window,js_name=studioState)]
    fn read_state() -> String;
    #[wasm_bindgen(js_namespace=window,js_name=studioAction)]
    fn action(key: &str);
    #[wasm_bindgen(js_namespace=window,js_name=studioViewport)]
    fn viewport(x: f32, y: f32, w: f32, h: f32);
}
thread_local! {
    static EDITOR: RefCell<Option<(WeakEntity<Editor>,AsyncApp)>>=const{RefCell::new(None)};
}
#[wasm_bindgen]
pub fn refresh() {
    EDITOR.with_borrow_mut(|s| {
        if let Some((editor, cx)) = s {
            let _ = editor.update(cx, |ui, cx| {
                ui.replace_model();
                cx.notify();
            });
        }
    })
}

struct Editor {
    model: Model,
    width: f32,
    height: f32,
    scroll: usize,
    tab: Panel,
    last_selected: String,
    collapsed: Vec<String>,
}
impl Editor {
    fn new(cx: &mut Context<Self>) -> Self {
        EDITOR.with_borrow_mut(|s| *s = Some((cx.weak_entity(), cx.to_async())));
        Self {
            model: Model::read(),
            width: 0.,
            height: 0.,
            scroll: 0,
            tab: Panel::Viewport,
            last_selected: String::new(),
            collapsed: vec![],
        }
    }
    fn replace_model(&mut self) {
        let next = Model::read();
        if self.last_selected != next.selected {
            self.last_selected = next.selected.clone();
            if let Some(item) = next.items.iter().find(|o| o.id == next.selected) {
                self.collapsed.retain(|g| *g != item.group);
            }
        }
        self.model = next;
    }
    fn command(&mut self, key: &str) {
        if let Some(group) = key.strip_prefix("group:") {
            if self.collapsed.iter().any(|g| g == group) {
                self.collapsed.retain(|g| g != group)
            } else {
                self.collapsed.push(group.to_owned())
            }
            self.scroll = 0;
        } else if key == "layers" || key == "inspector" {
            let target = if key == "layers" {
                Panel::Layers
            } else {
                Panel::Inspector
            };
            self.tab = if self.tab == target {
                Panel::Viewport
            } else {
                target
            };
        } else {
            if key.starts_with("select:") {
                self.tab = Panel::Viewport;
            }
            action(key)
        }
    }
}

impl Render for Editor {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let size = window.viewport_size();
        self.width = size.width.into();
        self.height = size.height.into();
        let compact = self.width < 900.;
        let (l, r) = if compact {
            match self.tab {
                Panel::Viewport => (0., 0.),
                Panel::Layers => (224., 0.),
                Panel::Inspector => (0., 252.),
            }
        } else {
            (224., 252.)
        };
        let w = (self.width - l - r).max(0.);
        let h = (self.height - 126.).max(0.);
        viewport(l, 100., w, h);
        let mut root = div()
            .relative()
            .size_full()
            .overflow_hidden()
            .bg(rgb(BG))
            .text_color(rgb(TEXT))
            .font_family("IBM Plex Sans")
            .text_size(px(13.))
            .line_height(px(18.))
            .child(self.header(cx))
            .child(self.toolbar(cx))
            .child(self.footer());
        if l > 0. {
            root = root.child(self.hierarchy(cx, l, h));
        }
        if r > 0. {
            root = root.child(self.inspector(cx, r, h));
        }
        root
    }
}

#[wasm_bindgen(start)]
pub fn start() {
    gpui_platform::web_init();
    gpui_platform::single_threaded_web().run(|cx| {
        let fonts: Vec<Cow<'static, [u8]>> = vec![
            Cow::Borrowed(include_bytes!("../assets/IBMPlexSans-Regular.ttf")),
            Cow::Borrowed(include_bytes!("../assets/IBMPlexSans-SemiBold.ttf")),
        ];
        cx.text_system().add_fonts(fonts).expect("bundled fonts");
        cx.open_window(WindowOptions::default(), |window, cx| {
            let editor = cx.new(Editor::new);
            window.on_next_frame(|_, _| action("ready"));
            editor
        })
        .detach_and_log_err(cx);
        cx.activate(true);
    })
}
