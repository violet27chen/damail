use std::net::{TcpStream, ToSocketAddrs};
use std::path::PathBuf;
use std::time::Duration;
use tauri::{Manager, Url, WebviewWindow};

const OVERLAY_JS: &str = include_str!("offline-overlay.js");

fn server_file(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("server_url.txt"))
}

#[tauri::command]
fn get_server_url(app: tauri::AppHandle) -> Result<String, String> {
    let path = server_file(&app)?;
    Ok(std::fs::read_to_string(path)
        .unwrap_or_default()
        .trim()
        .to_string())
}

#[tauri::command]
fn save_server_url(app: tauri::AppHandle, url: String) -> Result<(), String> {
    let path = server_file(&app)?;
    std::fs::write(path, url.trim()).map_err(|e| e.to_string())
}

#[tauri::command]
fn clear_server_url(app: tauri::AppHandle) -> Result<(), String> {
    let path = server_file(&app)?;
    let _ = std::fs::remove_file(path);
    Ok(())
}

#[tauri::command]
fn check_server(url: String) -> Result<bool, String> {
    Ok(check_online(&url))
}

fn js_string(s: &str) -> String {
    format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""))
}

fn check_online(url: &str) -> bool {
    let Ok(u) = Url::parse(url) else {
        return false;
    };
    let Some(host) = u.host_str() else {
        return false;
    };
    let port = u
        .port_or_known_default()
        .unwrap_or(if u.scheme() == "https" { 443 } else { 80 });
    let Ok(addrs) = format!("{}:{}", host, port).to_socket_addrs() else {
        return false;
    };
    for socket in addrs {
        if TcpStream::connect_timeout(&socket, Duration::from_secs(2)).is_ok() {
            return true;
        }
    }
    false
}

fn monitor_connection(app: tauri::AppHandle, win: WebviewWindow, setup_url: String) {
    loop {
        std::thread::sleep(Duration::from_secs(4));
        if app.get_webview_window("main").is_none() {
            break;
        }
        let Ok(current) = win.url() else {
            continue;
        };
        // 还在本地启动页时不要叠加离线提示
        if setup_url.starts_with(&current.origin().ascii_serialization()) {
            continue;
        }
        let saved = get_server_url(app.clone()).unwrap_or_default();
        if saved.is_empty() {
            continue;
        }
        let online = check_online(&saved);
        let script = OVERLAY_JS
            .replace("__ONLINE__", if online { "true" } else { "false" })
            .replace("__SETUP_URL__", &js_string(&setup_url));
        let _ = win.eval(&script);
    }
}

pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            get_server_url,
            save_server_url,
            clear_server_url,
            check_server
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            if let Some(win) = app.get_webview_window("main") {
                let setup_url = win
                    .url()
                    .map(|u| format!("{}/index.html?change=1", u.origin().ascii_serialization()))
                    .unwrap_or_else(|_| "tauri://localhost/index.html?change=1".to_string());
                let _ = win.eval(&format!(
                    "window.__DAMAIL_SETUP_URL__ = {};",
                    js_string(&setup_url)
                ));
                std::thread::spawn(move || monitor_connection(handle, win, setup_url));
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running damail desktop");
}
