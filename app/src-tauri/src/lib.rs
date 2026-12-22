//! The desktop shell of «Розкрій». The UI and the engine (WebAssembly) live in the web view; this
//! side only does what a page cannot: real files, the app's data folder, the XLSX export, and
//! handing a printout (a PDF the UI made) to the system's viewer, telling the UI what Windows will
//! ask before an update, and opening the releases page. Every command that touches files is async, so a slow disk or a
//! network share never freezes the window.

use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde::Deserialize;
use serde_json::Value;
use tauri::{AppHandle, Manager};

/// `<data dir>/WoodWay/Rozkriy` (`%APPDATA%` on Windows, `~/Library/Application Support` on macOS,
/// `~/.local/share` on Linux): settings and the autosaved session.
fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app.path().data_dir().map_err(|e| e.to_string())?;
    let dir = base.join("WoodWay").join("Rozkriy");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// Names of files in the data folder: letters, digits, `-`, `_` and `.` only, so a name can never
/// leave the folder.
fn data_file(app: &AppHandle, name: &str) -> Result<PathBuf, String> {
    let safe = !name.is_empty()
        && !name.starts_with('.')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    if !safe {
        return Err(format!("bad data file name {name:?}"));
    }
    Ok(data_dir(app)?.join(name))
}

/// A lock per target file: the commands run off the main thread, so two autosaves of one file could
/// otherwise overlap on its temporary file. Writes to different files do not wait for each other: a
/// slow PDF save to a network share must not hold up the session's autosave while the window closes.
/// An entry lives only while a write of its file runs or waits.
static WRITE_LOCKS: Mutex<BTreeMap<PathBuf, Arc<Mutex<()>>>> = Mutex::new(BTreeMap::new());

/// Runs `f` while no other write of the same file runs in this process.
fn with_path_lock<T>(path: &Path, f: impl FnOnce() -> T) -> T {
    let key = std::path::absolute(path).unwrap_or_else(|_| path.to_path_buf());
    let lock = WRITE_LOCKS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .entry(key.clone())
        .or_default()
        .clone();
    let out = {
        let _one_at_a_time = lock.lock().unwrap_or_else(|e| e.into_inner());
        f()
    };
    let mut locks = WRITE_LOCKS.lock().unwrap_or_else(|e| e.into_inner());
    // Only the map's handle and this one left: nobody else writes or waits for this file. (A new
    // writer takes its handle under the map's lock, so it is counted here or finds no entry.)
    if Arc::strong_count(&lock) == 2 {
        locks.remove(&key);
    }
    out
}

/// The temporary file of a write: beside the target, its whole name kept (so `job.wwcut` and
/// `job.pdf` never share one) and the process id added, which keeps two copies of the app (or an
/// old one still closing) off each other's file.
fn temp_path(path: &Path) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(format!(".{}.tmp-write", std::process::id()));
    path.with_file_name(name)
}

/// Writes through a temporary file and a rename, so a crash never leaves half a file. The data is
/// on the disk (`sync_all`) before the rename makes it the file, so a power cut leaves either the
/// old file or the new one, never an empty one.
fn write_atomic(path: &Path, contents: &[u8]) -> Result<(), String> {
    with_path_lock(path, || write_atomic_locked(path, contents))
}

fn write_atomic_locked(path: &Path, contents: &[u8]) -> Result<(), String> {
    let tmp = temp_path(path);
    let written = fs::File::create(&tmp).and_then(|mut f| {
        f.write_all(contents)?;
        f.sync_all()
    });
    if let Err(e) = written {
        let _ = fs::remove_file(&tmp);
        return Err(e.to_string());
    }
    fs::rename(&tmp, path).map_err(|e| {
        // The target may be locked (a PDF open in a viewer): leave no temporary file behind.
        let _ = fs::remove_file(&tmp);
        e.to_string()
    })?;
    // On Unix the rename itself is only durable once the folder is synced too.
    #[cfg(unix)]
    if let Some(dir) = path.parent()
        && let Ok(d) = fs::File::open(dir)
    {
        let _ = d.sync_all();
    }
    Ok(())
}

/// The commands below take a path from the UI (a file the person chose in a dialog, or the job's
/// own file). They touch only the kinds of file the app makes, by an absolute path: whatever script
/// might ever run in the web view could not read other files, nor drop a program somewhere (the
/// Startup folder) through them.
fn checked_path(path: &str, kinds: &[&str]) -> Result<PathBuf, String> {
    let p = PathBuf::from(path);
    let kind_ok = p
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| kinds.iter().any(|k| e.eq_ignore_ascii_case(k)));
    if p.is_absolute() && kind_ok {
        Ok(p)
    } else {
        Err(format!(
            "not a file this app opens or writes ({}): {path}",
            kinds
                .iter()
                .map(|k| format!(".{k}"))
                .collect::<Vec<_>>()
                .join(", ")
        ))
    }
}

const PROJECT_KINDS: &[&str] = &["wwcut"];

#[tauri::command(async)]
fn read_text(path: String) -> Result<String, String> {
    let path = checked_path(&path, PROJECT_KINDS)?;
    fs::read_to_string(&path).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn write_text(path: String, contents: String) -> Result<(), String> {
    write_atomic(&checked_path(&path, PROJECT_KINDS)?, contents.as_bytes())
}

#[tauri::command(async)]
fn load_data(app: AppHandle, name: String) -> Result<Option<String>, String> {
    let path = data_file(&app, &name)?;
    match fs::read_to_string(&path) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command(async)]
fn save_data(app: AppHandle, name: String, contents: String) -> Result<(), String> {
    let path = data_file(&app, &name)?;
    write_atomic(&path, contents.as_bytes())
}

/// Moves a data file the UI could not read (a damaged settings or autosave file) aside as
/// `<name>.bad-<unix seconds>` in the same folder, so the next save does not overwrite what may still
/// be recovered by hand. Returns the new file name, or None when there was no such file.
#[tauri::command(async)]
fn backup_data(app: AppHandle, name: String) -> Result<Option<String>, String> {
    let path = data_file(&app, &name)?;
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let backup = format!("{name}.bad-{secs}");
    with_path_lock(&path, || {
        match fs::rename(&path, path.with_file_name(&backup)) {
            Ok(()) => Ok(Some(backup)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    })
}

/// A workbook described by the UI: sheets of plain tables.
#[derive(Deserialize)]
struct Book {
    sheets: Vec<BookSheet>,
}

#[derive(Deserialize)]
struct BookSheet {
    name: String,
    columns: Vec<BookColumn>,
    /// Cells: a number, a string, or null for an empty cell.
    rows: Vec<Vec<Value>>,
}

#[derive(Deserialize)]
struct BookColumn {
    header: String,
    width: Option<f64>,
    /// An Excel number format such as `0.0` or `0.00%`.
    format: Option<String>,
}

#[tauri::command(async)]
fn export_xlsx(path: String, book: Book) -> Result<(), String> {
    use rust_xlsxwriter::{Format, FormatBorder, Workbook};
    let path = checked_path(&path, &["xlsx"])?;
    let mut wb = Workbook::new();
    let head = Format::new()
        .set_bold()
        .set_background_color("#E8EEF2")
        .set_border_bottom(FormatBorder::Thin);
    for sheet in &book.sheets {
        let ws = wb.add_worksheet();
        ws.set_name(&sheet.name).map_err(|e| e.to_string())?;
        let formats: Vec<Option<Format>> = sheet
            .columns
            .iter()
            .map(|c| c.format.as_ref().map(|f| Format::new().set_num_format(f)))
            .collect();
        for (ci, col) in sheet.columns.iter().enumerate() {
            let c = ci as u16;
            ws.write_string_with_format(0, c, &col.header, &head)
                .map_err(|e| e.to_string())?;
            if let Some(w) = col.width {
                ws.set_column_width(c, w).map_err(|e| e.to_string())?;
            }
        }
        for (ri, row) in sheet.rows.iter().enumerate() {
            let r = ri as u32 + 1;
            for (ci, cell) in row.iter().enumerate() {
                let c = ci as u16;
                let fmt = formats.get(ci).and_then(Option::as_ref);
                let res = match (cell, fmt) {
                    (Value::Number(n), Some(f)) => {
                        ws.write_number_with_format(r, c, n.as_f64().unwrap_or(0.0), f)
                    }
                    (Value::Number(n), None) => ws.write_number(r, c, n.as_f64().unwrap_or(0.0)),
                    (Value::String(s), _) => ws.write_string(r, c, s),
                    (Value::Bool(b), _) => ws.write_boolean(r, c, *b),
                    _ => continue,
                };
                res.map_err(|e| e.to_string())?;
            }
        }
        if !sheet.columns.is_empty() {
            ws.set_freeze_panes(1, 0).map_err(|e| e.to_string())?;
            let last_col = sheet.columns.len() as u16 - 1;
            ws.autofilter(0, 0, sheet.rows.len() as u32, last_col)
                .map_err(|e| e.to_string())?;
        }
    }
    // Through write_atomic: a failure half way leaves the workbook that was there before.
    let bytes = wb.save_to_buffer().map_err(|e| e.to_string())?;
    write_atomic(&path, &bytes)
}

/// Writes a binary file (a PDF the UI made). The bytes come as the raw request body, the
/// destination in the `path` header (URI-encoded, so any file name survives the header). When the
/// web view falls back from its custom protocol to `postMessage`, the same bytes arrive as a JSON
/// array of numbers (as `tauri-plugin-fs` also accepts).
#[tauri::command(async)]
fn write_binary(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let bytes = body_bytes(request.body())?;
    let path = request
        .headers()
        .get("path")
        .and_then(|v| v.to_str().ok())
        .ok_or("no path header")?;
    let path = percent_decode(path)?;
    write_atomic(&checked_path(&path, &["pdf"])?, &bytes)
}

fn body_bytes(body: &tauri::ipc::InvokeBody) -> Result<std::borrow::Cow<'_, [u8]>, String> {
    use std::borrow::Cow;
    match body {
        tauri::ipc::InvokeBody::Raw(bytes) => Ok(Cow::Borrowed(bytes)),
        tauri::ipc::InvokeBody::Json(Value::Array(items)) => items
            .iter()
            .map(|v| v.as_u64().and_then(|n| u8::try_from(n).ok()))
            .collect::<Option<Vec<u8>>>()
            .map(Cow::Owned)
            .ok_or_else(|| "expected bytes 0-255".to_string()),
        _ => Err("expected raw bytes".into()),
    }
}

fn percent_decode(s: &str) -> Result<String, String> {
    let mut out = Vec::with_capacity(s.len());
    let b = s.as_bytes();
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            let hex = std::str::from_utf8(&b[i + 1..i + 3]).map_err(|e| e.to_string())?;
            out.push(u8::from_str_radix(hex, 16).map_err(|e| e.to_string())?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|e| e.to_string())
}

/// The printouts' folder: in this user's own cache folder (`%LOCALAPPDATA%\expert.woodway.rozkriy`,
/// `~/Library/Caches/...`, `~/.cache/...`), not the shared `/tmp`, where another user's folder of
/// the same name would be in the way.
fn print_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("print"))
}

/// Printouts older than a day have been printed: cleared out on start, and again when a printout is
/// made at least an hour after the last clean (the app can stay open for weeks: a second start only
/// brings the running window forward).
fn clean_print_dir(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let old = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok())
            .is_some_and(|age| age.as_secs() > 24 * 3600);
        if old {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// The least time between two cleans of the print folder, in seconds.
const PRINT_CLEAN_EVERY: u64 = 3600;

/// When the print folder was last cleaned, in seconds since 1970 (0: not yet).
static PRINT_CLEANED: AtomicU64 = AtomicU64::new(0);

fn unix_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Whether the print folder is due a clean at `now`, taking the turn if so: true at most once in
/// `PRINT_CLEAN_EVERY`, however many printouts are made at once. A clock put back counts as due.
fn claim_print_clean(last: &AtomicU64, now: u64) -> bool {
    let prev = last.load(Ordering::Relaxed);
    let due = now.checked_sub(prev).is_none_or(|d| d >= PRINT_CLEAN_EVERY);
    due && last
        .compare_exchange(prev, now, Ordering::Relaxed, Ordering::Relaxed)
        .is_ok()
}

/// Cleans the print folder in the background when it is due (`claim_print_clean`).
fn clean_print_dir_if_due(dir: &Path) {
    if claim_print_clean(&PRINT_CLEANED, unix_secs()) {
        let dir = dir.to_path_buf();
        std::thread::spawn(move || clean_print_dir(&dir));
    }
}

/// The longest title kept in a printout's file name, in characters: the name stays well under the
/// 255-byte limit of Linux and macOS even in Cyrillic (two bytes a letter).
const PRINT_TITLE_CHARS: usize = 60;

/// A printout's file name: the job's title (letters, digits, `-` and `_`, at most
/// `PRINT_TITLE_CHARS` of them) and a time stamp.
fn print_file_name(name: &str, stamp: u128) -> String {
    let stem = name.strip_suffix(".pdf").unwrap_or(name);
    let safe: String = stem
        .chars()
        .take(PRINT_TITLE_CHARS)
        .map(|c| {
            if c.is_alphanumeric() || matches!(c, '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    format!("{safe}-{stamp}.pdf")
}

/// A fresh path for a printout in the app's cache folder: «Друк» opens it in the PDF viewer, which
/// prints it. A new name each time, because a viewer may still hold the last one.
#[tauri::command(async)]
fn print_file_path(app: AppHandle, name: String) -> Result<String, String> {
    let dir = print_dir(&app)?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    clean_print_dir_if_due(&dir);
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    Ok(dir
        .join(print_file_name(&name, stamp))
        .to_string_lossy()
        .into_owned())
}

/// Opens a printout made by `print_file_path` in the system's PDF viewer. Only files in that
/// folder: the page cannot ask the shell to open anything else.
#[tauri::command(async)]
fn open_file(app: AppHandle, path: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let dir = print_dir(&app)?;
    let file = Path::new(&path);
    if file.parent() != Some(dir.as_path())
        || file.extension().and_then(|e| e.to_str()) != Some("pdf")
    {
        return Err("opens only the app's own printouts".into());
    }
    app.opener()
        .open_path(path, None::<&str>)
        .map_err(|e| e.to_string())
}

/// What Windows asks before it installs an update; the UI says so before the app closes for it.
/// - `none`: nothing. The app is installed for this account only, and its update too; and on macOS
///   and Linux, where the app updates in place.
/// - `confirm`: UAC's «Так». The app is installed for every account, and this one is an administrator
///   (elevated now, or able to say «Так»).
/// - `password`: an administrator's password. Installed for every account, and this one is standard.
#[tauri::command]
fn update_consent() -> &'static str {
    #[cfg(windows)]
    {
        if windows_install::for_this_account() {
            "none"
        } else if windows_admin::can_elevate() {
            "confirm"
        } else {
            "password"
        }
    }
    #[cfg(not(windows))]
    {
        "none"
    }
}

/// The updater, told to install the update the way this copy was installed: the MSI installs for
/// every account unless it is asked otherwise (windows/main.wxs).
fn updater_plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R, tauri_plugin_updater::Config>
{
    let builder = tauri_plugin_updater::Builder::new();
    #[cfg(windows)]
    let builder = if windows_install::for_this_account() {
        builder.installer_args(windows_install::FOR_THIS_ACCOUNT)
    } else {
        builder
    };
    builder.build()
}

/// The releases page the update dialog links to (`RELEASES_PAGE` in src/lib/updates.svelte.ts).
const RELEASES_PAGE: &str =
    "https://github.com/woodway-expert/woodway-cutting-releases/releases/latest";

/// Opens the releases page in the system's browser. It takes no address: the page cannot ask the
/// shell to open any other.
#[tauri::command(async)]
fn open_release_page(app: AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_url(RELEASES_PAGE, None::<&str>)
        .map_err(|e| e.to_string())
}

/// The pages of the donation notice and the source code's, asked for by name: as above, the page cannot have any other
/// address opened. `SUPPORT_PAGES` of app/src/lib/support.svelte.ts shows the same ones.
#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
enum SupportPage {
    Site,
    Jar,
    Code,
}

impl SupportPage {
    fn url(self) -> &'static str {
        match self {
            Self::Site => "https://dobrovolskyi.com.ua",
            Self::Jar => "https://send.monobank.ua/jar/3KMKUPJ4TP",
            Self::Code => "https://github.com/ThatHunky/rozkriy",
        }
    }
}

/// Opens one of these pages in the system's browser.
#[tauri::command(async)]
fn open_support_page(app: AppHandle, page: SupportPage) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_url(page.url(), None::<&str>)
        .map_err(|e| e.to_string())
}

#[cfg(windows)]
mod windows_install {
    use std::path::{Path, PathBuf};
    use windows_sys::Win32::Foundation::ERROR_SUCCESS;
    use windows_sys::Win32::System::Registry::{
        HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ, RegGetValueW,
    };

    /// The MSI's properties for an install for this account only, without an administrator.
    pub const FOR_THIS_ACCOUNT: [&str; 2] = ["ALLUSERS=2", "MSIINSTALLPERUSER=1"];

    /// `Software\<publisher>\<productName>` of tauri.conf.json, where the MSI writes its folder: under
    /// HKCU for an install for this account, under HKLM for every account.
    pub const KEY: &str = "Software\\WoodWay\\Розкрій";

    /// Whether the running copy is the one installed for this account only (a PC may have both).
    pub fn for_this_account() -> bool {
        let Ok(exe) = std::env::current_exe() else {
            return false;
        };
        is_in(&exe, install_dir(HKEY_CURRENT_USER)) && !is_in(&exe, install_dir(HKEY_LOCAL_MACHINE))
    }

    /// Whether the program file lies in the folder, however either is written: the MSI's shortcuts name
    /// the program by its short path (`C:\Users\9C1D~1\…`), and letters may differ in case.
    pub fn is_in(exe: &Path, dir: Option<PathBuf>) -> bool {
        let plain = |p: &Path| {
            let full = std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
            PathBuf::from(full.to_string_lossy().to_lowercase())
        };
        match (exe.parent(), dir) {
            // Compared by parts, so the backslash the MSI writes at the end does not count.
            (Some(parent), Some(dir)) => plain(parent) == plain(&dir),
            _ => false,
        }
    }

    fn install_dir(root: HKEY) -> Option<PathBuf> {
        let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
        let (key, name) = (wide(KEY), wide("InstallDir"));
        let mut buf = [0u16; 1024];
        let mut bytes = size_of_val(&buf) as u32;
        // SAFETY: the strings end with a zero, and `bytes` is the size of `buf`; RegGetValueW writes
        // no more than that and ends the text with a zero.
        let status = unsafe {
            RegGetValueW(
                root,
                key.as_ptr(),
                name.as_ptr(),
                RRF_RT_REG_SZ,
                std::ptr::null_mut(),
                buf.as_mut_ptr().cast(),
                &mut bytes,
            )
        };
        if status != ERROR_SUCCESS {
            return None;
        }
        let end = buf.iter().position(|&c| c == 0)?;
        (end > 0).then(|| PathBuf::from(String::from_utf16_lossy(&buf[..end])))
    }
}

#[cfg(windows)]
mod windows_admin {
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::Security::{
        CheckTokenMembership, CreateWellKnownSid, GetTokenInformation, TOKEN_ELEVATION_TYPE,
        TOKEN_QUERY, TokenElevationType, TokenElevationTypeDefault, WinBuiltinAdministratorsSid,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    /// True when the process is elevated or the account is an administrator (UAC's split token).
    /// Any failure to tell answers true: the guard must never hide an update from an administrator.
    pub fn can_elevate() -> bool {
        elevation_type().is_none_or(|t| t != TokenElevationTypeDefault || in_administrators())
    }

    /// `Full` (elevated) or `Limited` (an administrator's filtered token, which has an elevated
    /// twin) both mean UAC's «Так» works; `Default` is a standard account, or UAC switched off.
    fn elevation_type() -> Option<TOKEN_ELEVATION_TYPE> {
        // SAFETY: plain Win32 calls on this process's own token, closed before returning.
        unsafe {
            let mut token: HANDLE = std::ptr::null_mut();
            if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
                return None;
            }
            let mut kind: TOKEN_ELEVATION_TYPE = 0;
            let mut len = 0u32;
            let ok = GetTokenInformation(
                token,
                TokenElevationType,
                (&mut kind as *mut TOKEN_ELEVATION_TYPE).cast(),
                size_of::<TOKEN_ELEVATION_TYPE>() as u32,
                &mut len,
            );
            CloseHandle(token);
            (ok != 0).then_some(kind)
        }
    }

    /// With no split token (UAC off), membership in Administrators is what counts.
    fn in_administrators() -> bool {
        // SAFETY: the SID buffer is SECURITY_MAX_SID_SIZE (68) bytes, as CreateWellKnownSid needs.
        unsafe {
            let mut sid = [0u8; 68];
            let mut size = sid.len() as u32;
            if CreateWellKnownSid(
                WinBuiltinAdministratorsSid,
                std::ptr::null_mut(),
                sid.as_mut_ptr().cast(),
                &mut size,
            ) == 0
            {
                return true;
            }
            let mut member = 0;
            if CheckTokenMembership(std::ptr::null_mut(), sid.as_mut_ptr().cast(), &mut member) == 0
            {
                return true;
            }
            member != 0
        }
    }
}

pub fn run() {
    tauri::Builder::default()
        // First: a second start hands over to the running window instead of opening another one
        // that would overwrite the same settings and autosave.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .plugin(updater_plugin())
        .setup(|app| {
            if let Ok(dir) = print_dir(app.handle()) {
                clean_print_dir_if_due(&dir);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            read_text,
            write_text,
            load_data,
            save_data,
            backup_data,
            export_xlsx,
            write_binary,
            print_file_path,
            open_file,
            update_consent,
            open_release_page,
            open_support_page
        ])
        .run(tauri::generate_context!())
        .expect("error while running the application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_long_title_is_cut_by_characters() {
        let title = "Шафа-купе ".repeat(30);
        let name = print_file_name(&format!("{title}.pdf"), 1_700_000_000_000);
        let stem = name.strip_suffix("-1700000000000.pdf").unwrap();
        assert_eq!(stem.chars().count(), PRINT_TITLE_CHARS);
        assert!(name.len() < 255);
        assert!(stem.starts_with("Шафа-купе_Шафа"));
    }

    #[test]
    fn a_short_title_is_kept() {
        assert_eq!(print_file_name("Кухня 2.pdf", 5), "Кухня_2-5.pdf");
    }

    #[test]
    fn bytes_arrive_raw_or_as_a_json_array() {
        use tauri::ipc::InvokeBody;
        assert_eq!(
            &*body_bytes(&InvokeBody::Raw(vec![1, 2, 255])).unwrap(),
            &[1, 2, 255]
        );
        let json = InvokeBody::Json(serde_json::json!([37, 80, 68, 70]));
        assert_eq!(&*body_bytes(&json).unwrap(), b"%PDF");
        assert!(body_bytes(&InvokeBody::Json(serde_json::json!([256]))).is_err());
        assert!(body_bytes(&InvokeBody::Json(serde_json::json!({"a": 1}))).is_err());
    }

    #[test]
    fn write_atomic_replaces_the_file_and_leaves_no_temporary() {
        let dir = std::env::temp_dir().join(format!("rozkriy-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("session.json");
        write_atomic(&file, b"one").unwrap();
        write_atomic(&file, b"two").unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"two");
        let left: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name())
            .collect();
        assert_eq!(left.len(), 1, "{left:?}");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_write_waits_only_for_writes_of_the_same_file() {
        use std::sync::mpsc;
        use std::time::Duration;
        let dir = std::env::temp_dir().join(format!("rozkriy-locks-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let (slow, session) = (dir.join("job.pdf"), dir.join("session.json"));
        // A slow write of one file (a PDF on a network share) holds its lock...
        let (release, wait) = mpsc::channel::<()>();
        let (entered, held) = mpsc::channel::<()>();
        let held_path = slow.clone();
        let slow_write = std::thread::spawn(move || {
            with_path_lock(&held_path, || {
                entered.send(()).unwrap();
                wait.recv().unwrap();
            })
        });
        held.recv().unwrap();
        // ...while another file is written at once.
        let (done, written) = mpsc::channel();
        let target = session.clone();
        std::thread::spawn(move || done.send(write_atomic(&target, b"{}")).unwrap());
        let res = written.recv_timeout(Duration::from_secs(10));
        release.send(()).unwrap();
        slow_write.join().unwrap();
        assert_eq!(
            res,
            Ok(Ok(())),
            "the autosave waited for the other file's write"
        );
        // Nothing waits any more: no lock is kept.
        assert!(
            !WRITE_LOCKS
                .lock()
                .unwrap()
                .keys()
                .any(|k| k.starts_with(&dir))
        );
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn writes_of_one_file_take_turns() {
        let dir = std::env::temp_dir().join(format!("rozkriy-turns-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("session.json");
        let writers: Vec<_> = (0..4u8)
            .map(|n| {
                let file = file.clone();
                std::thread::spawn(move || {
                    for _ in 0..25 {
                        write_atomic(&file, &[n; 4096]).unwrap();
                    }
                })
            })
            .collect();
        for w in writers {
            w.join().unwrap();
        }
        let bytes = fs::read(&file).unwrap();
        assert_eq!(bytes.len(), 4096);
        assert!(bytes.iter().all(|&b| b == bytes[0]));
        let left: Vec<_> = fs::read_dir(&dir).unwrap().flatten().collect();
        assert_eq!(left.len(), 1);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn files_of_one_name_get_their_own_temporary() {
        let dir = Path::new("out");
        assert_ne!(
            temp_path(&dir.join("job.wwcut")),
            temp_path(&dir.join("job.pdf"))
        );
        assert_eq!(temp_path(&dir.join("job.pdf")).parent(), Some(dir));
    }

    #[test]
    fn the_print_folder_is_cleaned_at_most_once_an_hour() {
        let last = AtomicU64::new(0);
        let start = 1_800_000_000;
        assert!(claim_print_clean(&last, start), "on start");
        assert!(!claim_print_clean(&last, start + 1));
        assert!(!claim_print_clean(&last, start + PRINT_CLEAN_EVERY - 1));
        assert!(claim_print_clean(&last, start + PRINT_CLEAN_EVERY));
        assert!(!claim_print_clean(&last, start + PRINT_CLEAN_EVERY + 60));
        // A clock put back does not stop the cleaning.
        assert!(claim_print_clean(&last, start - 10));
    }

    #[test]
    fn update_consent_answers() {
        // The test program is not an installed copy, so on Windows the account decides.
        let expected: &[&str] = if cfg!(windows) {
            &["confirm", "password"]
        } else {
            &["none"]
        };
        assert!(expected.contains(&update_consent()), "{}", update_consent());
    }

    #[cfg(windows)]
    #[test]
    fn the_copy_for_this_account_is_known_by_its_folder() {
        use windows_install::is_in;
        let exe = Path::new(r"C:\Users\Олена\AppData\Local\Programs\WoodWay\Rozkriy\rozkriy.exe");
        let dir = |s: &str| Some(PathBuf::from(s));
        assert!(is_in(
            exe,
            dir(r"c:\users\олена\appdata\local\programs\WoodWay\Rozkriy\")
        ));
        assert!(is_in(
            exe,
            dir(r"C:\Users\Олена\AppData\Local\Programs\WoodWay\Rozkriy")
        ));
        assert!(!is_in(exe, dir(r"C:\Program Files\WoodWay\Rozkriy\")));
        assert!(!is_in(
            exe,
            dir(r"C:\Users\Олена\AppData\Local\Programs\WoodWay\")
        ));
        assert!(!is_in(exe, None));
    }

    #[cfg(windows)]
    #[test]
    fn the_copy_for_this_account_is_known_by_its_short_path_too() {
        let dir = std::env::temp_dir().join(format!("rozkriy long name {}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let out = std::process::Command::new("cmd")
            .args(["/c", "for", "%A", "in", "(.)", "do", "@echo", "%~sA"])
            .current_dir(&dir)
            .output()
            .unwrap();
        let short = PathBuf::from(String::from_utf8_lossy(&out.stdout).trim());
        // The same folder as it is on a disk that keeps no short names.
        eprintln!("short: {}", short.display());
        let known = windows_install::is_in(&short.join("rozkriy.exe"), Some(dir.clone()));
        fs::remove_dir_all(&dir).unwrap();
        assert!(known, "{}", short.display());
    }

    #[cfg(windows)]
    #[test]
    fn the_registry_key_is_the_one_the_installer_writes() {
        let conf: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let key = format!(
            "Software\\{}\\{}",
            conf["bundle"]["publisher"].as_str().unwrap(),
            conf["productName"].as_str().unwrap()
        );
        assert_eq!(windows_install::KEY, key);
    }
}
