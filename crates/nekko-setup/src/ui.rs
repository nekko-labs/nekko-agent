//! The window: one borderless card (design 01 to 09), drawn on the CPU with
//! softbuffer, fed by the worker thread through the event loop.

use std::num::NonZeroU32;
use std::rc::Rc;
use std::sync::mpsc::Sender;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use resvg::tiny_skia::Pixmap;
use winit::application::ApplicationHandler;
use winit::dpi::{LogicalSize, PhysicalPosition};
use winit::event::{ElementState, KeyEvent, MouseButton, WindowEvent};
use winit::event_loop::{ActiveEventLoop, ControlFlow, EventLoop, EventLoopProxy};
use winit::keyboard::{Key, NamedKey};
use winit::window::{CursorIcon, Window, WindowId, WindowLevel};

use crate::install::{Cmd, Failure, Installer, Msg, Sink, Step, spawn_worker};
use crate::scene::{Action, Chrome, Frame, H, Hit, Scene, Sub, W};

/// The words one platform puts on the card.
#[derive(Clone, Debug)]
pub struct Texts {
    pub preparing: &'static str,
    /// Carries `{n}`, replaced with the percentage.
    pub copying: &'static str,
    pub finishing: &'static str,
}

pub const READY: &str = "Nekko is ready. Let's make something beautiful!";

impl Texts {
    fn label(&self, step: Step, fraction: f32) -> String {
        match step {
            Step::Preparing => self.preparing.to_string(),
            Step::Copying => self.copying.replace("{n}", &format!("{}", (fraction * 100.0).floor() as u32)),
            Step::Finishing => self.finishing.to_string(),
        }
    }
}

impl Sink for EventLoopProxy<Msg> {
    fn send(&self, msg: Msg) {
        let _ = self.send_event(msg);
    }
}

#[derive(Clone, Debug, PartialEq)]
enum State {
    Installing,
    NeedsClose,
    /// Done: the bar fills, then folds into Open.
    Ready,
    /// Open was pressed: the card stays until the app has started.
    Opening,
    Failed,
}

struct App {
    scene: Scene,
    texts: Texts,
    version: String,
    window: Option<Rc<Window>>,
    surface: Option<softbuffer::Surface<Rc<Window>, Rc<Window>>>,
    backdrop: Option<(u32, u32, bool, Pixmap)>,
    state: State,
    frame: Frame,
    shown: f32,
    target: f32,
    step: Step,
    reveal_from: Option<Instant>,
    done_at: Option<Instant>,
    last_tick: Instant,
    cursor: (f32, f32),
    /// The install, until the window is up: it starts only once there is a
    /// card to show it, and goes back to the caller if no window can be made.
    pending: Option<Box<dyn Installer>>,
    proxy: EventLoopProxy<Msg>,
    cmd: Option<Sender<Cmd>>,
    worker: Option<JoinHandle<()>>,
    failure: Option<Failure>,
    window_failed: bool,
}

const REVEAL: Duration = Duration::from_millis(350);
/// Hold a full bar this long before it folds into Open (design 01).
const HOLD_FULL: Duration = Duration::from_millis(350);

/// Shows the card and runs the install. Hands the installer back, unstarted,
/// when no window can be made (no display), so the caller can install without one.
pub fn run(installer: Box<dyn Installer>, texts: Texts) -> Option<Box<dyn Installer>> {
    let event_loop = match EventLoop::<Msg>::with_user_event().build() {
        Ok(l) => l,
        Err(err) => {
            crate::log::write(&format!("no event loop: {err}"));
            return Some(installer);
        }
    };
    let version = installer.version();
    let proxy = event_loop.create_proxy();
    let mut app = App {
        scene: Scene::new(Chrome::current()),
        frame: Frame {
            hover: None,
            pressed: None,
            progress: Some((0.0, texts.preparing.to_string())),
            action: None,
            reveal: 0.0,
            check: 0.0,
            dimmed: false,
        },
        texts,
        version,
        window: None,
        surface: None,
        backdrop: None,
        state: State::Installing,
        shown: 0.0,
        target: 0.0,
        step: Step::Preparing,
        reveal_from: None,
        done_at: None,
        last_tick: Instant::now(),
        cursor: (-1.0, -1.0),
        pending: Some(installer),
        proxy,
        cmd: None,
        worker: None,
        failure: None,
        window_failed: false,
    };
    if let Err(err) = event_loop.run_app(&mut app) {
        crate::log::write(&format!("event loop ended: {err}"));
    }
    if app.window_failed { app.pending.take() } else { None }
}

impl App {
    fn make_window(&mut self, event_loop: &ActiveEventLoop) -> anyhow::Result<()> {
        let mut attrs = Window::default_attributes()
            .with_title("Nekko Agent Setup")
            .with_inner_size(LogicalSize::new(W as f64, H as f64))
            .with_resizable(false)
            .with_visible(false);
        if let Some(monitor) = event_loop.primary_monitor().or_else(|| event_loop.available_monitors().next()) {
            let scale = monitor.scale_factor();
            let (mw, mh) = (monitor.size().width as f64, monitor.size().height as f64);
            let pos = monitor.position();
            attrs = attrs.with_position(PhysicalPosition::new(
                pos.x as f64 + (mw - W as f64 * scale) / 2.0,
                pos.y as f64 + (mh - H as f64 * scale) / 2.0 - 24.0 * scale,
            ));
        }
        attrs = platform_attributes(attrs);
        let window = Rc::new(event_loop.create_window(attrs)?);
        after_create(&window);
        let context = softbuffer::Context::new(window.clone()).map_err(|e| anyhow::anyhow!("{e}"))?;
        let surface = softbuffer::Surface::new(&context, window.clone()).map_err(|e| anyhow::anyhow!("{e}"))?;
        self.surface = Some(surface);
        self.window = Some(window.clone());
        self.redraw_now();
        window.set_visible(true);
        // The disk image's own window is right where the card opens, and macOS may keep
        // Finder in front: float the card, or Open ends up hidden behind that window.
        if cfg!(target_os = "macos") {
            window.set_window_level(WindowLevel::AlwaysOnTop);
        }
        window.focus_window();
        if let Some(installer) = self.pending.take() {
            let (cmd, worker) = spawn_worker(installer, self.proxy.clone());
            self.cmd = Some(cmd);
            self.worker = Some(worker);
        }
        Ok(())
    }

    fn send(&self, cmd: Cmd) {
        if let Some(tx) = &self.cmd {
            let _ = tx.send(cmd);
        }
    }

    fn redraw_now(&mut self) {
        if let Some(w) = &self.window {
            w.request_redraw();
        }
    }

    fn scale(&self) -> f32 {
        let Some(window) = &self.window else { return 1.0 };
        window.inner_size().width as f32 / W
    }

    fn draw(&mut self) {
        let Some(window) = self.window.clone() else { return };
        let size = window.inner_size();
        let (Some(w), Some(h)) = (NonZeroU32::new(size.width), NonZeroU32::new(size.height)) else { return };
        let scale = size.width as f32 / W;
        let dimmed = self.frame.dimmed;
        let fresh =
            !matches!(&self.backdrop, Some((bw, bh, d, _)) if *bw == size.width && *bh == size.height && *d == dimmed);
        if fresh {
            let mut pixmap = Pixmap::new(size.width, size.height).expect("a non-empty window");
            let backdrop = self.scene.render_static(scale, dimmed);
            pixmap.draw_pixmap(0, 0, backdrop.as_ref(), &Default::default(), Default::default(), None);
            self.backdrop = Some((size.width, size.height, dimmed, pixmap));
        }
        let Some((_, _, _, backdrop)) = &self.backdrop else { return };
        let mut pixmap = backdrop.clone();
        self.scene.render_frame(&self.frame, scale, &mut pixmap);
        let Some(surface) = self.surface.as_mut() else { return };
        if surface.resize(w, h).is_err() {
            return;
        }
        let Ok(mut buffer) = surface.buffer_mut() else { return };
        for (dst, px) in buffer.iter_mut().zip(pixmap.pixels()) {
            // The card is opaque, so premultiplied channels are the colour.
            *dst = (u32::from(px.red()) << 16) | (u32::from(px.green()) << 8) | u32::from(px.blue());
        }
        let _ = buffer.present();
    }

    /// Advances the animations; true while something is still moving.
    fn tick(&mut self) -> bool {
        let now = Instant::now();
        let dt = (now - self.last_tick).as_secs_f32().min(0.1);
        self.last_tick = now;
        let mut moving = false;

        if self.frame.progress.is_some() {
            let gap = self.target - self.shown;
            if gap.abs() > 0.001 {
                self.shown += gap * (dt * 9.0).min(1.0);
                moving = true;
            } else if self.shown != self.target {
                self.shown = self.target;
                moving = true;
            }
            let label = self.texts.label(self.step, self.shown);
            self.frame.progress = Some((self.shown, label));
        }

        if self.state == State::Ready && self.reveal_from.is_none() {
            let done_at = *self.done_at.get_or_insert(now);
            if self.shown >= 0.995 && now - done_at >= HOLD_FULL {
                self.reveal_from = Some(now);
            }
            moving = true;
        }

        if let Some(from) = self.reveal_from {
            let t = ((now - from).as_secs_f32() / REVEAL.as_secs_f32()).min(1.0);
            // Draw the frame that lands on 1 too, not only the ones before it.
            if self.frame.reveal != t {
                self.frame.reveal = t;
                moving = true;
            }
            if self.state == State::Ready && self.frame.check != t {
                self.frame.check = t;
                moving = true;
            }
        }
        moving
    }

    fn show_action(&mut self, action: Action, keep_progress: bool) {
        if !keep_progress {
            self.frame.progress = None;
        }
        self.frame.action = Some(action);
        self.reveal_from = Some(Instant::now());
    }

    fn back_to_installing(&mut self) {
        self.state = State::Installing;
        self.failure = None;
        self.shown = 0.0;
        self.target = 0.0;
        self.step = Step::Preparing;
        self.done_at = None;
        self.reveal_from = None;
        self.frame.dimmed = false;
        self.frame.reveal = 0.0;
        self.frame.check = 0.0;
        self.frame.action = None;
        self.frame.progress = Some((0.0, self.texts.preparing.to_string()));
    }

    fn on_msg(&mut self, msg: Msg) {
        match msg {
            Msg::Progress(fraction, step) => {
                if self.state == State::Installing {
                    // The bar never runs backwards.
                    self.target = self.target.max(fraction);
                    self.step = step;
                }
            }
            Msg::NeedsClose => {
                self.state = State::NeedsClose;
                let sub = format!(
                    "Nekko Agent is open. Your chats are saved; it closes for a moment to update to {}.",
                    self.version
                );
                self.show_action(Action { button: "Close and update".into(), sub: Sub::Plain(sub) }, false);
            }
            Msg::Done => {
                self.state = State::Ready;
                self.target = 1.0;
                self.step = Step::Finishing;
                self.frame.action = Some(Action { button: "Open".into(), sub: Sub::Plain(READY.into()) });
            }
            // Handled in user_event, which can end the event loop.
            Msg::Opened => {}
            Msg::Failed(failure) => {
                self.state = State::Failed;
                // Open log has to be readable over the card.
                if let Some(w) = &self.window {
                    w.set_window_level(WindowLevel::Normal);
                }
                self.frame.dimmed = true;
                let sub = Sub::Error {
                    summary: failure.summary.clone(),
                    hint: failure.hint.clone(),
                    link: "Open log".into(),
                };
                self.failure = Some(failure);
                self.show_action(Action { button: "Try again".into(), sub }, true);
            }
        }
        self.redraw_now();
    }

    fn activate(&mut self, hit: Hit, event_loop: &ActiveEventLoop) {
        match hit {
            Hit::Minimize => {
                if let Some(w) = &self.window {
                    w.set_minimized(true);
                }
            }
            Hit::Close => self.close(event_loop),
            Hit::Link => open_path(&crate::log::path()),
            Hit::Button => match self.state {
                State::NeedsClose => {
                    self.send(Cmd::CloseAndContinue);
                    self.back_to_installing();
                }
                State::Failed => {
                    self.send(Cmd::Retry);
                    self.back_to_installing();
                }
                State::Ready => {
                    self.state = State::Opening;
                    self.send(Cmd::Open);
                }
                State::Installing | State::Opening => {}
            },
        }
    }

    fn close(&mut self, event_loop: &ActiveEventLoop) {
        if self.state == State::Installing {
            // The worker is mid-install and cannot be joined. On Windows the
            // NSIS installer carries on by itself; elsewhere the copy goes to a
            // temporary name first, so stopping here leaves nothing half done.
            crate::log::write("closed while installing");
            event_loop.exit();
            return;
        }
        self.send(Cmd::Quit);
        self.finish(event_loop);
    }

    fn finish(&mut self, event_loop: &ActiveEventLoop) {
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
        event_loop.exit();
    }

    fn update_hover(&mut self) {
        let hover = self.scene.hit(&self.frame, self.cursor.0, self.cursor.1);
        if hover != self.frame.hover {
            self.frame.hover = hover;
            if let Some(w) = &self.window {
                let icon = match hover {
                    Some(Hit::Button) | Some(Hit::Link) => CursorIcon::Pointer,
                    _ => CursorIcon::Default,
                };
                w.set_cursor(icon);
            }
            self.redraw_now();
        }
    }
}

impl ApplicationHandler<Msg> for App {
    fn resumed(&mut self, event_loop: &ActiveEventLoop) {
        if self.window.is_some() || self.window_failed {
            return;
        }
        if let Err(err) = self.make_window(event_loop) {
            crate::log::write(&format!("no window: {err:#}"));
            self.window_failed = true;
            self.send(Cmd::Quit);
            event_loop.exit();
        }
    }

    fn user_event(&mut self, event_loop: &ActiveEventLoop, msg: Msg) {
        if matches!(msg, Msg::Opened) {
            if let Some(w) = &self.window {
                w.set_visible(false);
            }
            self.finish(event_loop);
            return;
        }
        self.on_msg(msg);
    }

    fn window_event(&mut self, event_loop: &ActiveEventLoop, _id: WindowId, event: WindowEvent) {
        match event {
            WindowEvent::CloseRequested => self.close(event_loop),
            WindowEvent::RedrawRequested => self.draw(),
            WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => {
                self.backdrop = None;
                self.redraw_now();
            }
            WindowEvent::CursorMoved { position, .. } => {
                let scale = self.scale();
                self.cursor = (position.x as f32 / scale, position.y as f32 / scale);
                self.update_hover();
            }
            WindowEvent::CursorLeft { .. } => {
                self.cursor = (-1.0, -1.0);
                self.update_hover();
            }
            WindowEvent::MouseInput { state: ElementState::Pressed, button: MouseButton::Left, .. } => {
                match self.scene.hit(&self.frame, self.cursor.0, self.cursor.1) {
                    Some(hit) => {
                        self.frame.pressed = Some(hit);
                        self.redraw_now();
                    }
                    None => {
                        if let Some(w) = &self.window {
                            let _ = w.drag_window();
                        }
                    }
                }
            }
            WindowEvent::MouseInput { state: ElementState::Released, button: MouseButton::Left, .. } => {
                let pressed = self.frame.pressed.take();
                let hit = self.scene.hit(&self.frame, self.cursor.0, self.cursor.1);
                if pressed.is_some() && pressed == hit {
                    self.activate(hit.expect("checked"), event_loop);
                }
                self.redraw_now();
            }
            WindowEvent::KeyboardInput {
                event: KeyEvent { logical_key, state: ElementState::Pressed, .. }, ..
            } => match logical_key {
                Key::Named(NamedKey::Enter) | Key::Named(NamedKey::Space)
                    if self.frame.action.is_some() && self.frame.reveal >= 1.0 =>
                {
                    self.activate(Hit::Button, event_loop);
                }
                Key::Named(NamedKey::Escape) if self.state != State::Installing => self.close(event_loop),
                _ => {}
            },
            _ => {}
        }
    }

    fn about_to_wait(&mut self, event_loop: &ActiveEventLoop) {
        if self.window.is_none() {
            return;
        }
        if self.tick() {
            self.redraw_now();
            event_loop.set_control_flow(ControlFlow::WaitUntil(Instant::now() + Duration::from_millis(16)));
        } else {
            event_loop.set_control_flow(ControlFlow::Wait);
        }
    }
}

fn platform_attributes(attrs: winit::window::WindowAttributes) -> winit::window::WindowAttributes {
    #[cfg(windows)]
    {
        use winit::platform::windows::{IconExtWindows, WindowAttributesExtWindows};
        use winit::window::Icon;
        let mut attrs = attrs.with_decorations(false).with_undecorated_shadow(true);
        if let Ok(icon) = Icon::from_resource(1, None) {
            attrs = attrs.with_window_icon(Some(icon.clone())).with_taskbar_icon(Some(icon));
        }
        attrs
    }
    #[cfg(target_os = "macos")]
    {
        use winit::platform::macos::WindowAttributesExtMacOS;
        use winit::window::WindowButtons;
        // The real traffic lights over the card, with only close enabled (design 06).
        attrs
            .with_titlebar_transparent(true)
            .with_title_hidden(true)
            .with_fullsize_content_view(true)
            .with_enabled_buttons(WindowButtons::CLOSE)
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        use winit::platform::wayland::WindowAttributesExtWayland;
        attrs.with_decorations(false).with_name("nekko-agent-setup", "Nekko Agent Setup")
    }
}

#[allow(unused_variables)]
fn after_create(window: &Window) {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Graphics::Dwm::{DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND, DwmSetWindowAttribute};
        use winit::raw_window_handle::{HasWindowHandle, RawWindowHandle};
        if let Ok(handle) = window.window_handle()
            && let RawWindowHandle::Win32(h) = handle.as_raw()
        {
            let preference = DWMWCP_ROUND;
            // Windows 11 rounds the borderless card like any other window. Older
            // Windows ignores the attribute and keeps square corners.
            unsafe {
                DwmSetWindowAttribute(
                    h.hwnd.get() as _,
                    DWMWA_WINDOW_CORNER_PREFERENCE as u32,
                    (&preference as *const i32).cast(),
                    std::mem::size_of::<i32>() as u32,
                );
            }
        }
    }
}

/// Opens a file in the system's default app (the log, from the failure card).
pub fn open_path(path: &std::path::Path) {
    let mut cmd = if cfg!(windows) {
        let mut c = std::process::Command::new("notepad.exe");
        c.arg(path);
        c
    } else if cfg!(target_os = "macos") {
        let mut c = std::process::Command::new("open");
        c.arg("-t").arg(path);
        c
    } else {
        let mut c = std::process::Command::new("xdg-open");
        c.arg(path);
        c
    };
    let _ = cmd.spawn();
}
