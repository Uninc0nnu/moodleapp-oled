use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};
use url::Url;

#[tauri::command]
async fn open_sso_login(app: AppHandle, launch_url: String) -> Result<(), String> {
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
    let parsed = Url::parse(&url).map_err(|e| format!("Invalid URL: {e}"))?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("Only http/https URLs are allowed".into());
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", parsed.as_str()])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Failed to open browser: {e}"))?;
    }

    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![open_sso_login, open_external_url])
        .run(tauri::generate_context!())
        .expect("error while running Moodle OLED desktop");
}
