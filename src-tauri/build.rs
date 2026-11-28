fn main() {
    // Only these app commands exist for the webview (capabilities/main.json
    // allows them by name); nothing else is reachable from the page.
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(
            tauri_build::AppManifest::new().commands(&["sse_open", "sse_close", "notify"]),
        ),
    )
    .expect("failed to run tauri-build");
}
