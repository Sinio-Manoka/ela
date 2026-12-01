mod backend;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    if std::env::args_os().nth(1).is_some_and(|arg| arg == "--ela-mcp-stdio") {
        if let Err(error) = backend::relay_stdio() {
            eprintln!("Workspace tools bridge: {error}");
            std::process::exit(1);
        }
        return;
    }
    if let Err(error) = tracing_subscriber::fmt().try_init() {
        eprintln!("Failed to initialize application logging: {error}");
    }

    tracing::info!("Starting Ela IDE");

    let builder = tauri::Builder::default();

    #[cfg(desktop)]
    let builder = {
        use tauri_plugin_window_state::StateFlags;

        builder
            .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.unminimize();
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }))
            .plugin(
                tauri_plugin_window_state::Builder::new()
                    .with_state_flags(
                        StateFlags::all() - StateFlags::DECORATIONS - StateFlags::VISIBLE,
                    )
                    .build(),
            )
    };

    builder
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            backend::install(app)?;

            #[cfg(all(desktop, not(target_os = "macos")))]
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_decorations(false);
            }

            Ok(())
        })
        .invoke_handler(backend::invoke_handler())
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
