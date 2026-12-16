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
        let escaped = parsed.as_str().replace('\'', "''");
        let ps_cmd = format!("Start-Process '{escaped}'");
        std::process::Command::new("powershell.exe")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-WindowStyle",
                "Hidden",
                "-Command",
                &ps_cmd,
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Failed to open browser: {e}"))?;
    }

    Ok(())
}

fn ipc_response(status: u16, body: String) -> tauri::http::Response<Vec<u8>> {
    tauri::http::Response::builder()
        .status(status)
        .header("Access-Control-Allow-Origin", "*")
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
                _ => ipc_response(404, "Not Found".into()),
            }
        })
        .invoke_handler(tauri::generate_handler![open_sso_login, open_external_url])
        .run(tauri::generate_context!())
        .expect("error while running Moodle OLED desktop");
}
