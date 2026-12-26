use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};
use url::Url;

#[tauri::command]
async fn open_sso_login(app: AppHandle, launch_url: String) -> Result<(), String> {
    open_sso_login_impl(app, launch_url).await
}

async fn open_sso_login_impl(app: AppHandle, launch_url: String) -> Result<(), String> {
    let parsed_launch = Url::parse(&launch_url).map_err(|e| format!("Invalid URL: {e}"))?;
    let launch_origin = parsed_launch.origin().ascii_serialization();

    // Close any previous SSO window if still open.
    if let Some(existing) = app.get_webview_window("sso-login") {
        let _ = existing.close();
    }

    let app_handle = app.clone();
    let relaunched = Arc::new(AtomicBool::new(false));
    let launch_url_for_nav = launch_url.clone();

    WebviewWindowBuilder::new(
        &app,
        "sso-login",
        WebviewUrl::External(parsed_launch),
    )
    .title("Connexion Moodle / CAS")
    .inner_size(520.0, 720.0)
    .additional_browser_args("--disable-web-security")
    .on_navigation(move |nav_url| {
        let url_str = nav_url.as_str().to_string();

        // 1. Intercept custom URL scheme token callback (moodlemobileoled:// or moodlemobile://).
        if url_str.starts_with("moodlemobileoled://") || url_str.starts_with("moodlemobile://") {
            if let Some(main_win) = app_handle.get_webview_window("main") {
                if let Ok(serialized) = serde_json::to_string(&url_str) {
                    let _ = main_win.eval(&format!(
                        "window.handleOpenURL && window.handleOpenURL({serialized});"
                    ));
                }
            }
            if let Some(sso_win) = app_handle.get_webview_window("sso-login") {
                let _ = sso_win.close();
            }
            return false;
        }

        // 2. Workaround for CAS providers (e.g. Sorbonne Université) that drop wantsurl and land on /my/:
        //    once back on the Moodle origin outside /login/ and launch.php, auto-reopen launch.php once.
        if !relaunched.load(Ordering::SeqCst) {
            let same_origin = nav_url.origin().ascii_serialization() == launch_origin;
            let path = nav_url.path().to_lowercase();
            let is_auth_or_launch = path.contains("/login/")
                || path.contains("/admin/tool/mobile/launch.php")
                || path.contains("logout.php");

            if same_origin && !is_auth_or_launch {
                relaunched.store(true, Ordering::SeqCst);
                let target = launch_url_for_nav.clone();
                let app_clone = app_handle.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(250));
                    if let Some(sso_win) = app_clone.get_webview_window("sso-login") {
                        if let Ok(serialized) = serde_json::to_string(&target) {
                            let _ = sso_win.eval(&format!("window.location.replace({serialized});"));
                        }
                    }
                });
            }
        }

        true
    })
    .build()
    .map_err(|e| format!("Failed to open SSO window: {e}"))?;

    Ok(())
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    open_external_url_impl(url)
}

fn open_external_url_impl(url: String) -> Result<(), String> {
    let parsed = Url::parse(&url).map_err(|e| format!("Invalid URL: {e}"))?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("Only http/https URLs are allowed".into());
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        std::process::Command::new("explorer.exe")
            .arg(parsed.as_str())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Failed to open browser: {e}"))?;
    }

    Ok(())
}

fn sanitize_path_segment(input: &str, fallback: &str) -> String {
    let cleaned: String = input
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            c if c.is_control() => '_',
            _ => c,
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.').trim();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.chars().take(120).collect()
    }
}

fn is_blocked_extension(filename: &str) -> bool {
    let lower = filename.to_lowercase();
    let blocked = [
        ".exe", ".bat", ".cmd", ".ps1", ".vbs", ".vbe", ".js", ".jse",
        ".msi", ".msp", ".scr", ".com", ".hta", ".jar", ".reg", ".wsf", ".wsh",
    ];
    blocked.iter().any(|ext| lower.ends_with(ext))
}

fn resolve_download_base_dir(custom_dir: Option<&str>) -> Result<(std::path::PathBuf, String), String> {
    if let Some(raw) = custom_dir {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            if trimmed.contains("..") {
                return Err("Path traversal is not allowed".into());
            }
            let lower = trimmed.to_lowercase().replace('/', "\\");
            let blocked_roots = ["c:\\windows", "c:\\program files", "c:\\program files (x86)"];
            if blocked_roots.iter().any(|r| lower == *r || lower.starts_with(&format!("{r}\\"))) {
                return Err("System directory is not allowed".into());
            }
            let p = std::path::PathBuf::from(trimmed);
            if p.is_absolute() {
                return Ok((p, trimmed.to_string()));
            }
            // Allow friendly presets ("downloads", "documents", "desktop").
            if let Ok(home) = std::env::var("USERPROFILE") {
                match lower.as_str() {
                    "documents" => {
                        let d = std::path::PathBuf::from(home).join("Documents").join("Moodle Desktop");
                        return Ok((d, "Documents/Moodle Desktop".into()));
                    }
                    "desktop" | "bureau" => {
                        let d = std::path::PathBuf::from(home).join("Desktop").join("Moodle Desktop");
                        return Ok((d, "Bureau/Moodle Desktop".into()));
                    }
                    _ => {}
                }
            }
            return Err("Invalid download directory".into());
        }
    }
    let home = std::env::var("USERPROFILE").map_err(|e| format!("USERPROFILE missing: {e}"))?;
    let d = std::path::PathBuf::from(home).join("Downloads").join("Moodle Desktop");
    Ok((d, "Téléchargements/Moodle Desktop".into()))
}

fn save_ue_file(custom_dir: Option<&str>, ue: &str, name: &str, bytes: &[u8]) -> Result<String, String> {
    let (base_dir, display_base) = resolve_download_base_dir(custom_dir)?;
    let safe_ue = sanitize_path_segment(ue, "Autres");
    let safe_name = sanitize_path_segment(name, "document");
    if is_blocked_extension(&safe_name) {
        return Err("Blocked executable file extension".into());
    }
    let dir = base_dir.join(&safe_ue);
    std::fs::create_dir_all(&dir).map_err(|e| format!("mkdir failed: {e}"))?;
    let mut final_name = safe_name.clone();
    let mut out_path = dir.join(&final_name);
    if out_path.exists() {
        let existing_len = std::fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0);
        if existing_len == bytes.len() as u64 {
            return Ok(format!("{display_base}/{safe_ue}/{final_name}"));
        }
        let path_obj = std::path::Path::new(&safe_name);
        let stem = path_obj.file_stem().and_then(|s| s.to_str()).unwrap_or(&safe_name);
        let ext = path_obj.extension().and_then(|s| s.to_str());
        let mut idx = 2u32;
        loop {
            final_name = match ext {
                Some(e) if !e.is_empty() => format!("{stem} ({idx}).{e}"),
                _ => format!("{stem} ({idx})"),
            };
            out_path = dir.join(&final_name);
            if !out_path.exists() || idx >= 999 {
                break;
            }
            idx += 1;
        }
    }
    std::fs::write(&out_path, bytes).map_err(|e| format!("write failed: {e}"))?;
    Ok(format!("{display_base}/{safe_ue}/{final_name}"))
}

fn open_temp_file(name: &str, bytes: &[u8]) -> Result<String, String> {
    let safe_name = sanitize_path_segment(name, "document");
    if is_blocked_extension(&safe_name) {
        return Err("Blocked executable file extension".into());
    }
    let dir = std::env::temp_dir().join("Moodle Desktop");
    std::fs::create_dir_all(&dir).map_err(|e| format!("mkdir failed: {e}"))?;
    let out_path = dir.join(&safe_name);
    std::fs::write(&out_path, bytes).map_err(|e| format!("write failed: {e}"))?;

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        std::process::Command::new("explorer.exe")
            .arg(&out_path)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Failed to open file: {e}"))?;
    }

    Ok(out_path.to_string_lossy().into_owned())
}

fn ipc_response(status: u16, body: String) -> tauri::http::Response<Vec<u8>> {
    tauri::http::Response::builder()
        .status(status)
        .header("Access-Control-Allow-Origin", "*")
        .header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        .header("Access-Control-Allow-Headers", "*")
        .header("Content-Type", "text/plain; charset=utf-8")
        .body(body.into_bytes())
        .unwrap()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .register_uri_scheme_protocol("moodleipc", |ctx, req| {
            let uri_str = req.uri().to_string();
            let parsed = match Url::parse(&uri_str)
                .or_else(|_| Url::parse(&format!("http://moodleipc.localhost{uri_str}")))
            {
                Ok(u) => u,
                Err(e) => return ipc_response(400, format!("Invalid URI: {e}")),
            };

            let target_url = parsed
                .query_pairs()
                .find(|(k, _)| k == "url")
                .map(|(_, v)| v.into_owned())
                .unwrap_or_default();

            match parsed.path() {
                "/open_external_url" => match open_external_url_impl(target_url) {
                    Ok(()) => ipc_response(200, "ok".into()),
                    Err(e) => ipc_response(500, e),
                },
                "/open_sso_login" => {
                    if let Err(e) = Url::parse(&target_url) {
                        return ipc_response(400, format!("Invalid URL: {e}"));
                    }
                    let app = ctx.app_handle().clone();
                    tauri::async_runtime::spawn(async move {
                        if let Err(e) = open_sso_login_impl(app.clone(), target_url).await {
                            if let Some(main_win) = app.get_webview_window("main") {
                                if let Ok(serialized) = serde_json::to_string(&format!("Erreur SSO: {e}")) {
                                    let _ = main_win.eval(&format!("alert({serialized});"));
                                }
                            }
                        }
                    });
                    ipc_response(200, "ok".into())
                }
                "/win_minimize" => {
                    if let Some(w) = ctx.app_handle().get_webview_window("main") {
                        let _ = w.minimize();
                    }
                    ipc_response(200, "ok".into())
                }
                "/win_toggle_maximize" => {
                    if let Some(w) = ctx.app_handle().get_webview_window("main") {
                        if w.is_maximized().unwrap_or(false) {
                            let _ = w.unmaximize();
                        } else {
                            let _ = w.maximize();
                        }
                    }
                    ipc_response(200, "ok".into())
                }
                "/win_close" => {
                    if let Some(w) = ctx.app_handle().get_webview_window("main") {
                        let _ = w.close();
                    }
                    ipc_response(200, "ok".into())
                }
                "/win_start_dragging" => {
                    if let Some(w) = ctx.app_handle().get_webview_window("main") {
                        let _ = w.start_dragging();
                    }
                    ipc_response(200, "ok".into())
                }
                "/save_file" => {
                    if req.method() == tauri::http::Method::OPTIONS {
                        return ipc_response(200, "ok".into());
                    }
                    let ue = parsed
                        .query_pairs()
                        .find(|(k, _)| k == "ue")
                        .map(|(_, v)| v.into_owned())
                        .unwrap_or_else(|| "Autres".into());
                    let name = parsed
                        .query_pairs()
                        .find(|(k, _)| k == "name")
                        .map(|(_, v)| v.into_owned())
                        .unwrap_or_else(|| "document".into());
                    let dir = parsed
                        .query_pairs()
                        .find(|(k, _)| k == "dir")
                        .map(|(_, v)| v.into_owned());
                    match save_ue_file(dir.as_deref(), &ue, &name, req.body()) {
                        Ok(saved) => ipc_response(200, saved),
                        Err(e) => ipc_response(500, e),
                    }
                }
                "/open_download_dir" => {
                    let dir = parsed
                        .query_pairs()
                        .find(|(k, _)| k == "dir")
                        .map(|(_, v)| v.into_owned());
                    match resolve_download_base_dir(dir.as_deref()) {
                        Ok((path, display)) => {
                            let _ = std::fs::create_dir_all(&path);
                            #[cfg(target_os = "windows")]
                            {
                                use std::os::windows::process::CommandExt;
                                const CREATE_NO_WINDOW: u32 = 0x08000000;
                                let _ = std::process::Command::new("explorer.exe")
                                    .arg(&path)
                                    .creation_flags(CREATE_NO_WINDOW)
                                    .spawn();
                            }
                            ipc_response(200, display)
                        }
                        Err(e) => ipc_response(400, e),
                    }
                }
                "/open_file" => {
                    if req.method() == tauri::http::Method::OPTIONS {
                        return ipc_response(200, "ok".into());
                    }
                    let name = parsed
                        .query_pairs()
                        .find(|(k, _)| k == "name")
                        .map(|(_, v)| v.into_owned())
                        .unwrap_or_else(|| "document".into());
                    match open_temp_file(&name, req.body()) {
                        Ok(path) => ipc_response(200, path),
                        Err(e) => ipc_response(400, e),
                    }
                }
                _ => ipc_response(404, "Not Found".into()),
            }
        })
        .invoke_handler(tauri::generate_handler![open_sso_login, open_external_url])
        .run(tauri::generate_context!())
        .expect("error while running Moodle Desktop");
}
