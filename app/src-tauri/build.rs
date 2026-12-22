fn main() {
    // The app's own commands are listed, so a window may call only those its capability allows
    // (capabilities/default.json); without the list every registered command is open to every window.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "read_text",
            "write_text",
            "load_data",
            "save_data",
            "backup_data",
            "export_xlsx",
            "write_binary",
            "print_file_path",
            "open_file",
            "update_consent",
            "open_release_page",
            "open_support_page",
        ]),
    ))
    .expect("failed to run the Tauri build script");
}
