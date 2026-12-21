use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;
use tauri::{Emitter, LogicalSize, Manager, Monitor, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;

// WebView2 browser flags. A covered or hidden window would otherwise be throttled by the browser engine to one timer
// tick per minute: the inactivity check, the sleep detection and the clock would all run late (or not at all).
// Every window that shares the WebView2 data folder must use exactly these flags, and the "main" window in
// tauri.conf.json (additionalBrowserArgs) must carry the same string: keep the two in sync.
const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows";

// The user setting "always on top" as last sent by the page; the watchdog below keeps the window in that state.
static WANT_TOP: AtomicBool = AtomicBool::new(false);

/// Applies the "always on top" setting and remembers it for the watchdog.
#[tauri::command]
fn keep_on_top(app: tauri::AppHandle, on: bool) {
    WANT_TOP.store(on, Ordering::SeqCst);
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.set_always_on_top(on);
    }
}

/// Windows can silently drop the topmost style (wake from Modern Standby, display changes, lock screen...), and the
/// window then ends up behind other apps. Every few seconds the real style is checked and, if it is missing while the
/// setting is on, set again. The window toolkit caches the flag and would ignore a plain "set to true", hence off + on.
#[cfg(windows)]
fn spawn_on_top_watchdog(app: tauri::AppHandle) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetWindowLongW, GWL_EXSTYLE, WS_EX_TOPMOST};
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(5));
        if !WANT_TOP.load(Ordering::SeqCst) {
            continue;
        }
        let Some(w) = app.get_webview_window("main") else { continue };
        if !w.is_visible().unwrap_or(false) || w.is_minimized().unwrap_or(false) {
            continue;
        }
        let Ok(hwnd) = w.hwnd() else { continue };
        // SAFETY: plain getter on a window handle that belongs to this process
        let ex = unsafe { GetWindowLongW(hwnd.0 as *mut std::ffi::c_void, GWL_EXSTYLE) } as u32;
        if ex & WS_EX_TOPMOST == 0 {
            let _ = w.set_always_on_top(false);
            let _ = w.set_always_on_top(true);
        }
    });
}

// First-launch window size (the minimum is 178x227, see tauri.conf.json).
// The width/height in tauri.conf.json are not applied on Windows (the OS default size is used),
// so the size is set explicitly, but only when there is no saved window state yet.
// After that the window-state plugin restores whatever size the user chose.
const START_SIZE: (f64, f64) = (218.0, 277.0);

/// True when the window-state plugin has not stored anything yet (first launch).
/// Must be evaluated before the plugin is initialized, because it creates the file.
fn is_first_launch() -> bool {
    match std::env::var_os("APPDATA") {
        Some(dir) => !std::path::Path::new(&dir)
            .join("com.gabmele.timer")
            .join(".window-state.json")
            .exists(),
        None => false,
    }
}

/// Asks the user where to save a text file and writes it there (the filter follows the file extension).
/// Returns false if the user cancelled the dialog.
#[tauri::command]
async fn save_text_file(app: tauri::AppHandle, name: String, content: String) -> Result<bool, String> {
    let ext = name.rsplit('.').next().unwrap_or("txt").to_lowercase();
    let Some(picked) = app
        .dialog()
        .file()
        .add_filter(ext.to_uppercase(), &[ext.as_str()])
        .set_file_name(&name)
        .blocking_save_file()
    else {
        return Ok(false);
    };
    let path = picked.into_path().map_err(|e| e.to_string())?;
    std::fs::write(path, content.as_bytes()).map_err(|e| e.to_string())?;
    Ok(true)
}

/// Asks the user for a JSON file and returns its text (None if cancelled). Capped at 20 MB.
#[tauri::command]
async fn open_text_file(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let Some(picked) = app.dialog().file().add_filter("JSON", &["json"]).blocking_pick_file() else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(|e| e.to_string())?;
    if std::fs::metadata(&path).map_err(|e| e.to_string())?.len() > 20 * 1024 * 1024 {
        return Err("file too large".into());
    }
    std::fs::read_to_string(path).map(Some).map_err(|e| e.to_string())
}

/// Milliseconds since the last keyboard/mouse input anywhere in the system (Windows only).
/// Returns None when the value is unavailable, so the frontend can disable auto-resume.
#[tauri::command]
fn idle_ms() -> Option<u64> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::SystemInformation::GetTickCount;
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
        let mut info = LASTINPUTINFO { cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
        // SAFETY: info is a valid, correctly sized LASTINPUTINFO; both calls are plain Win32 getters.
        unsafe {
            if GetLastInputInfo(&mut info) == 0 {
                return None;
            }
            // both values are 32-bit tick counts that wrap together: wrapping_sub is correct
            Some(GetTickCount().wrapping_sub(info.dwTime) as u64)
        }
    }
    #[cfg(not(windows))]
    {
        None
    }
}

/// PC sleep / modern standby / screen off, reported to the page as the event "power-sleep" with the moment it
/// happened (epoch ms), so a running timer can pause from that moment and the sleep is not counted as work.
/// The OS gives the process only a couple of seconds before suspending it (and the WebView with it): the event may
/// therefore reach the page only after wake-up, which is why it carries its own timestamp.
/// - PBT_APMSUSPEND: classic sleep / hibernate, and Modern Standby once the Desktop Activity Moderator suspends the
///   app (registering also opts the process in to that notification).
/// - console display off: Modern Standby turns the screen off right away, but can keep apps running for a while
///   before suspending them; the screen going off is the first sign the user has left.
/// "power-wake" is emitted on resume and when the screen comes back on.
#[cfg(windows)]
mod power {
    use std::ffi::c_void;
    use std::sync::OnceLock;
    use tauri::{AppHandle, Emitter};
    use windows_sys::Win32::System::Power::{
        PowerRegisterSuspendResumeNotification, PowerSettingRegisterNotification, DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS,
        POWERBROADCAST_SETTING,
    };
    use windows_sys::Win32::System::SystemServices::GUID_CONSOLE_DISPLAY_STATE;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        DEVICE_NOTIFY_CALLBACK, PBT_APMRESUMEAUTOMATIC, PBT_APMRESUMESUSPEND, PBT_APMSUSPEND, PBT_POWERSETTINGCHANGE,
    };

    static APP: OnceLock<AppHandle> = OnceLock::new();

    fn now_ms() -> u64 {
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
    }

    fn send(name: &str) {
        if let Some(app) = APP.get() {
            let _ = app.emit(name, now_ms());
        }
    }

    unsafe extern "system" fn on_power(_ctx: *const c_void, kind: u32, setting: *const c_void) -> u32 {
        match kind {
            PBT_APMSUSPEND => send("power-sleep"),
            PBT_APMRESUMEAUTOMATIC | PBT_APMRESUMESUSPEND => send("power-wake"),
            PBT_POWERSETTINGCHANGE if !setting.is_null() => {
                // SAFETY: for PBT_POWERSETTINGCHANGE the OS passes a valid POWERBROADCAST_SETTING
                let s = &*(setting as *const POWERBROADCAST_SETTING);
                let g = &s.PowerSetting;
                let c = &GUID_CONSOLE_DISPLAY_STATE;
                if g.data1 == c.data1 && g.data2 == c.data2 && g.data3 == c.data3 && g.data4 == c.data4 && s.DataLength >= 1 {
                    // 0 = off, 1 = on, 2 = dimmed (dimmed is not a sleep)
                    match s.Data[0] {
                        0 => send("power-sleep"),
                        1 => send("power-wake"),
                        _ => {}
                    }
                }
            }
            _ => {}
        }
        0
    }

    pub fn watch(app: AppHandle) {
        if APP.set(app).is_err() {
            return;
        }
        // the parameters must stay valid for as long as the registration exists (the whole app lifetime)
        let params: &'static mut DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS =
            Box::leak(Box::new(DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS { Callback: Some(on_power), Context: std::ptr::null_mut() }));
        let recipient = params as *mut DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS as *mut c_void;
        let mut h1: *mut c_void = std::ptr::null_mut();
        let mut h2: *mut c_void = std::ptr::null_mut();
        // SAFETY: recipient points to a leaked (never freed) DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS, as the API requires
        // for DEVICE_NOTIFY_CALLBACK; the handles are never unregistered (they live as long as the process).
        unsafe {
            PowerRegisterSuspendResumeNotification(DEVICE_NOTIFY_CALLBACK, recipient, &mut h1);
            PowerSettingRegisterNotification(&GUID_CONSOLE_DISPLAY_STATE, DEVICE_NOTIFY_CALLBACK, recipient, &mut h2);
        }
    }
}

// "Are you still there?" card: full logical size, the fraction of it used while the card is "small",
// and the distance from the work-area edge of each monitor.
// The window itself is resized (small, then full size) instead of scaling its content: window-border tools
// (e.g. Tacky Borders) draw the border around the real window, which would otherwise always show the full size.
const PROMPT_SIZE: (f64, f64) = (400.0, 240.0);
const PROMPT_SMALL: f64 = 0.7;
const PROMPT_MARGIN: f64 = 16.0;
// the grow is a fade-out, the resize, then a fade-in (done by the page on the two events); this is the fade-out time
const PROMPT_DIP_MS: u64 = 400;
// bumped on every new prompt, so a pending "grow" of an older prompt never touches a newer one
static PROMPT_GEN: AtomicU64 = AtomicU64::new(0);

/// Keeps only a 6-digit hex color (without '#'); anything else falls back to the default.
/// The values end up in a URL, so nothing else may pass through.
fn hex6(v: &str, default: &str) -> String {
    let v = v.trim_start_matches('#');
    if v.len() == 6 && v.chars().all(|c| c.is_ascii_hexdigit()) { v.to_string() } else { default.to_string() }
}

/// Sizes the card window (`scale` of the full size) and puts it at the chosen position of the monitor's work area.
fn place_prompt(win: &WebviewWindow, m: &Monitor, h: &str, v: &str, scale: f64) {
    let sf = m.scale_factor();
    let wa = m.work_area();
    let w_px = (PROMPT_SIZE.0 * scale * sf).round() as i32;
    let h_px = (PROMPT_SIZE.1 * scale * sf).round() as i32;
    let margin = (PROMPT_MARGIN * sf).round() as i32;
    let (wa_w, wa_h) = (wa.size.width as i32, wa.size.height as i32);
    let x = match h {
        "left" => wa.position.x + margin,
        "center" => wa.position.x + (wa_w - w_px) / 2,
        _ => wa.position.x + wa_w - w_px - margin,
    };
    let y = match v {
        "top" => wa.position.y + margin,
        "middle" => wa.position.y + (wa_h - h_px) / 2,
        _ => wa.position.y + wa_h - h_px - margin,
    };
    let _ = win.set_size(PhysicalSize::new(w_px as u32, h_px as u32));
    let _ = win.set_position(PhysicalPosition::new(x, y));
}

fn close_idle_prompts(app: &tauri::AppHandle) {
    for (label, w) in app.webview_windows() {
        if label.starts_with("idle-") {
            let _ = w.destroy();
        }
    }
}

/// Shows the "Are you still there?" card on every monitor, at the chosen position of its work area.
/// `end` is the deadline (epoch ms) so the cards and the main window count down in sync.
/// h: left | center | right, v: top | middle | bottom. Colors are 6-digit hex without '#':
/// ca / cb = gradient, tx = text color, pl = color of the plate behind the text.
/// The cards start small and are resized to full size `grow_after` ms later (a single step, no continuous scaling).
/// Async on purpose: creating windows from a synchronous command can deadlock on Windows.
#[tauri::command]
async fn show_idle_prompt(
    app: tauri::AppHandle,
    seconds: u32,
    end: u64,
    lang: String,
    h: String,
    v: String,
    ca: String,
    cb: String,
    tx: String,
    pl: String,
    grow_after: u64,
) -> Result<(), String> {
    close_idle_prompts(&app);
    let gen = PROMPT_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    let lang: String = lang.chars().filter(|c| c.is_ascii_alphabetic()).take(2).collect();
    // only known values end up in the URL
    let h = match h.as_str() { "left" => "left", "center" => "center", _ => "right" };
    let v = match v.as_str() { "top" => "top", "middle" => "middle", _ => "bottom" };
    let query = format!(
        "idle.html?s={}&end={}&lang={}&h={}&v={}&ca={}&cb={}&tx={}&pl={}",
        seconds.clamp(5, 120),
        end,
        lang,
        h,
        v,
        hex6(&ca, "ff9f1c"),
        hex6(&cb, "e8457c"),
        hex6(&tx, "101616"),
        hex6(&pl, "ffffff"),
    );
    let monitors = app.available_monitors().map_err(|e| e.to_string())?;
    for (i, m) in monitors.iter().enumerate() {
        // transparent + starts at opacity 0 (fade-in), so the moment before it is moved is not visible
        let win = WebviewWindowBuilder::new(&app, format!("idle-{i}"), WebviewUrl::App(query.clone().into()))
            .title("Sit-less Timer")
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .resizable(false)
            .always_on_top(true)
            .additional_browser_args(BROWSER_ARGS)
            .skip_taskbar(true)
            .focused(false)
            .build()
            .map_err(|e| e.to_string())?;
        place_prompt(&win, m, h, v, PROMPT_SMALL);
    }
    // grow to full size after the delay: the cards fade out, are resized while invisible, then fade back in.
    // Unless the prompt was closed or replaced meanwhile.
    // grow_after = 0 means the card never grows (setting turned off)
    if grow_after == 0 {
        return Ok(());
    }
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(grow_after.saturating_sub(PROMPT_DIP_MS)));
        if PROMPT_GEN.load(Ordering::SeqCst) != gen {
            return;
        }
        let _ = handle.emit("idle-grow-start", ());
        std::thread::sleep(Duration::from_millis(PROMPT_DIP_MS));
        if PROMPT_GEN.load(Ordering::SeqCst) != gen {
            return;
        }
        if let Ok(monitors) = handle.available_monitors() {
            for (i, m) in monitors.iter().enumerate() {
                if let Some(win) = handle.get_webview_window(&format!("idle-{i}")) {
                    place_prompt(&win, m, h, v, 1.0);
                }
            }
        }
        std::thread::sleep(Duration::from_millis(120));   // let the page re-fit to the new size
        if PROMPT_GEN.load(Ordering::SeqCst) == gen {
            let _ = handle.emit("idle-grow-end", ());
        }
    });
    Ok(())
}

#[tauri::command]
fn hide_idle_prompt(app: tauri::AppHandle) {
    PROMPT_GEN.fetch_add(1, Ordering::SeqCst);
    close_idle_prompts(&app);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let first_launch = is_first_launch();
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![save_text_file, open_text_file, idle_ms, show_idle_prompt, hide_idle_prompt, keep_on_top])
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        // The frameless window has no maximize button, so a maximized window could not be restored: it is never
        // maximized (Win+Up, dragging to the top edge, restoring from the taskbar or a saved maximized state).
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let tauri::WindowEvent::Resized(_) = event {
                    if window.is_maximized().unwrap_or(false) {
                        let _ = window.unmaximize();
                    }
                }
            }
        })
        .setup(move |app| {
            #[cfg(windows)]
            {
                power::watch(app.handle().clone());
                spawn_on_top_watchdog(app.handle().clone());
            }
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.set_maximizable(false);
                if w.is_maximized().unwrap_or(false) {
                    let _ = w.unmaximize();
                }
                if first_launch {
                    let _ = w.set_size(LogicalSize::new(START_SIZE.0, START_SIZE.1));
                }
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while starting Sit-less Timer");
}
