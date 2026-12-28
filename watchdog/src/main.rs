//! The dock's taskbar watchdog: gives Windows' taskbar back once the dock has ended, however it
//! ended (an exit, a kill, a crash, its job ended), and starts the dock again after a crash. Started
//! by src/native/watchdog.ts.
//!
//!   windowsbar-watchdog launch <dock window> <snapshot> [<dock exe> <ms>]
//!     Run and awaited by the dock, which puts a handle of itself, one of its "taskbar hidden" event
//!     and one of its memory shared with the watchdog into it and writes their values to its stdin:
//!     starts `watch` outside the dock's job, then exits 0 printing its pid once it is armed, or
//!     exits 1 printing why it is not.
//!   windowsbar-watchdog watch <dock handle> <dock window> <snapshot> <armed event> <hidden event> <state> [<dock exe> <ms>]
//!     Started by `launch` with the handles it names (<state> 0 when the dock gave none): waits for
//!     the dock to end. It lets go of the strips of the bars on other displays whose windows went
//!     with it. If the dock set the hidden event, it shows Explorer's taskbars on the other displays
//!     when the dock hid some, removes the dock's AppBar, gives Explorer's taskbar the state the dock
//!     put in the state byte (else the one kept in the snapshot, else 0: shown without auto-hide) and
//!     shows it, waiting for Explorer's taskbar when it has to, until the taskbar holds it a while
//!     (visible, on its monitor, with that auto-hide); then it drops the snapshot, which it repaired
//!     first when it held another state or none. A newer dock's watchdog taking over stops it and
//!     leaves the snapshot to that dock. Given the dock's exe, starts it again when the dock crashed
//!     after running `ms` or longer.
#![windows_subsystem = "windows"]

use std::ffi::{c_void, OsStr, OsString};
use std::io::{self, ErrorKind, Write};
use std::mem::{size_of, zeroed};
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use std::ptr::{null, null_mut};
use std::time::{Duration, Instant};

type Handle = *mut c_void;
type Hwnd = isize;

const PROCESS_DUP_HANDLE: u32 = 0x0040;
const PROCESS_CREATE_PROCESS: u32 = 0x0080;
const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
const DUPLICATE_CLOSE_SOURCE: u32 = 0x0001;
const DUPLICATE_SAME_ACCESS: u32 = 0x0002;
const INFINITE: u32 = u32::MAX;
const WAIT_OBJECT_0: u32 = 0;
const EXTENDED_STARTUPINFO_PRESENT: u32 = 0x0008_0000;
const CREATE_UNICODE_ENVIRONMENT: u32 = 0x0000_0400;
const PROC_THREAD_ATTRIBUTE_PARENT_PROCESS: usize = 0x0002_0000;
const PROC_THREAD_ATTRIBUTE_HANDLE_LIST: usize = 0x0002_0002;
const TOKEN_DUPLICATE: u32 = 0x0002;
const TOKEN_IMPERSONATE: u32 = 0x0004;
const TOKEN_QUERY: u32 = 0x0008;
const ABM_REMOVE: u32 = 1;
const ABM_GETSTATE: u32 = 4;
const ABM_SETSTATE: u32 = 10;
const ABS_AUTOHIDE: u32 = 1;
const SW_SHOWNA: i32 = 8;
const SM_SHUTTINGDOWN: i32 = 0x2000;
const WM_COPYDATA: u32 = 0x004A;
const SMTO_ABORTIFHUNG: u32 = 0x0002;
const MONITOR_DEFAULTTONEAREST: u32 = 2;
const FILE_MAP_READ: u32 = 0x0004;
/// The memory the dock shares (src/native/watchdog.ts): at 0 the state byte; at 1, 1 while it hides
/// Explorer's taskbars on other displays too; from 4 on, the windows of the bars on other displays,
/// 32 bits each, 0 for none.
const SECTION_BYTES: usize = 64;
/// How long a restore waits for Explorer's taskbar to take the state back.
const EXPLORER_WAIT: Duration = Duration::from_secs(600);
/// Between two tries of a restore while Explorer's taskbar is missing, without the lock.
const RETRY: Duration = Duration::from_secs(1);
/// How long Explorer's taskbar must hold the state given back before it counts as taken: Explorer
/// may hide it once more a moment after auto-hide goes off, later on a busy machine.
const STABLE: Duration = Duration::from_secs(2);
/// Between two checks that it holds.
const SAMPLE: Duration = Duration::from_millis(50);

#[repr(C)]
struct StartupInfoEx {
    cb: u32,
    reserved: *mut u16,
    desktop: *mut u16,
    title: *mut u16,
    /// dwX through dwFlags.
    unused: [u32; 8],
    show_window: u16,
    reserved2_size: u16,
    reserved2: *mut u8,
    std_handles: [Handle; 3],
    attributes: *mut c_void,
}

#[repr(C)]
struct ProcessInformation {
    process: Handle,
    thread: Handle,
    pid: u32,
    tid: u32,
}

/// `APPBARDATA` as `SHAppBarMessage` hands it to Explorer: the same layout for 32- and 64-bit
/// callers (a 32-bit window handle, a 64-bit `lParam`).
#[repr(C)]
struct AppBarData {
    size: u32,
    window: u32,
    message: u32,
    edge: u32,
    rect: [i32; 4],
    lparam: i64,
}

/// The `WM_COPYDATA` payload (`dwData` 0) `SHAppBarMessage` sends Explorer's taskbar: the data,
/// the message, the sender's process and the memory shared with Explorer for an answered
/// rectangle (none here).
#[repr(C)]
struct AppBarCommand {
    data: AppBarData,
    message: u32,
    padding: u32,
    output: u64,
    process: u32,
    padding_end: u32,
}
const _: () = assert!(size_of::<AppBarData>() == 40 && size_of::<AppBarCommand>() == 64);

/// `COPYDATASTRUCT`.
#[repr(C)]
struct CopyData {
    kind: usize,
    size: u32,
    data: *const c_void,
}

/// `MONITORINFO`.
#[repr(C)]
struct MonitorInfo {
    size: u32,
    monitor: [i32; 4],
    work: [i32; 4],
    flags: u32,
}

#[link(name = "kernel32")]
extern "system" {
    fn OpenProcess(access: u32, inherit: i32, pid: u32) -> Handle;
    fn GetCurrentProcess() -> Handle;
    fn GetProcessId(process: Handle) -> u32;
    fn DuplicateHandle(source_process: Handle, source: Handle, target_process: Handle, target: *mut Handle, access: u32, inherit: i32, options: u32) -> i32;
    fn GetExitCodeProcess(process: Handle, code: *mut u32) -> i32;
    fn TerminateProcess(process: Handle, code: u32) -> i32;
    fn QueryFullProcessImageNameW(process: Handle, flags: u32, name: *mut u16, size: *mut u32) -> i32;
    fn InitializeProcThreadAttributeList(list: *mut c_void, count: u32, flags: u32, size: *mut usize) -> i32;
    fn UpdateProcThreadAttribute(list: *mut c_void, flags: u32, attribute: usize, value: *const c_void, size: usize, previous: *mut c_void, returned: *mut usize) -> i32;
    fn DeleteProcThreadAttributeList(list: *mut c_void);
    fn CreateProcessW(
        application: *const u16,
        command_line: *mut u16,
        process_attributes: *const c_void,
        thread_attributes: *const c_void,
        inherit_handles: i32,
        flags: u32,
        environment: *const c_void,
        directory: *const u16,
        startup: *const StartupInfoEx,
        information: *mut ProcessInformation,
    ) -> i32;
    fn CreateMutexW(attributes: *const c_void, owned: i32, name: *const u16) -> Handle;
    fn ReleaseMutex(mutex: Handle) -> i32;
    fn CreateEventW(attributes: *const c_void, manual_reset: i32, signaled: i32, name: *const u16) -> Handle;
    fn SetEvent(event: Handle) -> i32;
    fn WaitForSingleObject(handle: Handle, ms: u32) -> u32;
    fn WaitForMultipleObjects(count: u32, handles: *const Handle, all: i32, ms: u32) -> u32;
    fn GetProcessTimes(process: Handle, created: *mut u64, ended: *mut u64, kernel: *mut u64, user: *mut u64) -> i32;
    fn CloseHandle(handle: Handle) -> i32;
    fn MapViewOfFile(section: Handle, access: u32, offset_high: u32, offset_low: u32, bytes: usize) -> *const u8;
    fn UnmapViewOfFile(view: *const u8) -> i32;
}

#[link(name = "advapi32")]
extern "system" {
    fn OpenProcessToken(process: Handle, access: u32, token: *mut Handle) -> i32;
}

#[link(name = "userenv")]
extern "system" {
    fn CreateEnvironmentBlock(environment: *mut *mut c_void, token: Handle, inherit: i32) -> i32;
    fn DestroyEnvironmentBlock(environment: *mut c_void) -> i32;
}

#[link(name = "user32")]
extern "system" {
    fn FindWindowExW(parent: Hwnd, after: Hwnd, class: *const u16, title: *const u16) -> Hwnd;
    fn GetWindowThreadProcessId(window: Hwnd, pid: *mut u32) -> u32;
    fn GetClassNameW(window: Hwnd, name: *mut u16, size: i32) -> i32;
    fn GetWindowTextW(window: Hwnd, text: *mut u16, size: i32) -> i32;
    fn IsWindowVisible(window: Hwnd) -> i32;
    fn IsWindow(window: Hwnd) -> i32;
    fn ShowWindowAsync(window: Hwnd, command: i32) -> i32;
    fn GetWindowRect(window: Hwnd, rect: *mut [i32; 4]) -> i32;
    fn MonitorFromWindow(window: Hwnd, flags: u32) -> isize;
    fn GetMonitorInfoW(monitor: isize, info: *mut MonitorInfo) -> i32;
    fn SendMessageTimeoutW(window: Hwnd, message: u32, wparam: usize, lparam: isize, flags: u32, ms: u32, result: *mut usize) -> isize;
    fn GetSystemMetrics(index: i32) -> i32;
}

fn wide(text: impl AsRef<OsStr>) -> Vec<u16> {
    text.as_ref().encode_wide().chain(Some(0)).collect()
}

fn image_name(pid: u32) -> Option<String> {
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return None;
        }
        let mut name = [0u16; 1024];
        let mut size = name.len() as u32;
        let ok = QueryFullProcessImageNameW(process, 0, name.as_mut_ptr(), &mut size);
        CloseHandle(process);
        (ok != 0).then(|| String::from_utf16_lossy(&name[..size as usize]))
    }
}

/// Explorer's taskbar (a window of `class`, see taskbar_class) and its process. The dock has a
/// Shell_TrayWnd of its own (tray-host.ts).
fn explorer_taskbar(class: &[u16]) -> Option<(Hwnd, u32)> {
    let mut tray = 0;
    loop {
        tray = unsafe { FindWindowExW(0, tray, class.as_ptr(), null()) };
        if tray == 0 {
            return None;
        }
        let mut pid = 0;
        unsafe { GetWindowThreadProcessId(tray, &mut pid) };
        if image_name(pid).is_some_and(|name| name.to_lowercase().ends_with("\\explorer.exe")) {
            return Some((tray, pid));
        }
    }
}

/// The class of the taskbar a restore gives the state back to. WINDOWSBAR_WATCHDOG_TASKBAR names
/// another for tests: one no window has, so that none of their restores reaches this machine's
/// taskbar (SHAppBarMessage is only sent once that taskbar is found).
fn taskbar_class() -> Vec<u16> {
    wide(std::env::var_os("WINDOWSBAR_WATCHDOG_TASKBAR").unwrap_or_else(|| "Shell_TrayWnd".into()))
}

/// The class of Explorer's taskbars on the other displays; for tests, that taskbar's class with
/// ".Secondary" (see taskbar_class).
fn secondary_class() -> Vec<u16> {
    wide(std::env::var_os("WINDOWSBAR_WATCHDOG_TASKBAR").map_or_else(
        || "Shell_SecondaryTrayWnd".into(),
        |class| {
            let mut class = class;
            class.push(".Secondary");
            class
        },
    ))
}

/// Shows each of Explorer's taskbars on the other displays that is hidden, as the dock hides those
/// of the displays it has bars on. Found by class alone, never by where they are: one hidden after
/// this watchdog was armed, one Explorer moved to another display or another scale, is shown all
/// the same. A window met twice ends the walk (one restacked meanwhile can send FindWindowEx back
/// to the first).
unsafe fn show_secondaries() {
    let class = secondary_class();
    let mut seen = Vec::new();
    let mut tray = 0;
    loop {
        tray = FindWindowExW(0, tray, class.as_ptr(), null());
        if tray == 0 || seen.contains(&tray) {
            return;
        }
        seen.push(tray);
        let mut pid = 0;
        GetWindowThreadProcessId(tray, &mut pid);
        if IsWindowVisible(tray) == 0 && image_name(pid).is_some_and(|name| name.to_lowercase().ends_with("\\explorer.exe")) {
            ShowWindowAsync(tray, SW_SHOWNA);
        }
    }
}

/// Has Explorer let go of the strip of each bar on another display among `bars` whose window is gone
/// (ended with the dock, or since): Explorer keeps it reserved, as the dock's own after a crash. A
/// bar still running lets go of its own: those are returned.
unsafe fn let_go_of_bars(bars: &[Hwnd]) -> Vec<Hwnd> {
    let (running, gone): (Vec<Hwnd>, Vec<Hwnd>) = bars.iter().copied().partition(|&bar| IsWindow(bar) != 0);
    if !gone.is_empty() {
        if let Some((tray, _)) = explorer_taskbar(&taskbar_class()) {
            for bar in gone {
                appbar(tray, ABM_REMOVE, bar, 0);
            }
        }
    }
    running
}

/// How long a restore waits for Explorer; WINDOWSBAR_WATCHDOG_WAIT_MS shortens it for tests.
fn explorer_wait() -> Duration {
    std::env::var("WINDOWSBAR_WATCHDOG_WAIT_MS").ok().and_then(|ms| ms.parse().ok()).map_or(EXPLORER_WAIT, Duration::from_millis)
}

/// Held by a watchdog for as long as it runs, but between the tries of a restore (see restore); one
/// per snapshot, so a test's never meets the dock's.
/// Only watchdogs open it, all with Explorer's token: each may, whatever its dock's.
fn lock_name(snapshot: &OsStr) -> Vec<u16> {
    let path = snapshot.to_string_lossy().to_lowercase();
    let hash = path.bytes().fold(0xcbf2_9ce4_8422_2325u64, |hash, byte| (hash ^ byte as u64).wrapping_mul(0x100_0000_01b3));
    wide(format!("Local\\WindowsBar.TaskbarWatchdog.{hash:016x}"))
}

fn launch(dock_window: Hwnd, snapshot: &OsStr, relaunch: Option<(&OsStr, u64)>) -> Result<u32, String> {
    let exe = std::env::current_exe().map_err(|error| error.to_string())?;
    let mut text = String::new();
    io::stdin().read_line(&mut text).map_err(|error| error.to_string())?;
    // "<dock> <hidden event> <state byte>": one of them is empty when the dock could not hand it
    // over. Without the state byte the snapshot is all there is.
    let mut handles = text.trim_end().split(' ').map(|value| value.parse::<usize>().ok());
    let dock = handles.next().flatten().ok_or("the dock gave no handle of itself")? as Handle;
    let hidden = handles.next().flatten().ok_or("the dock gave no handle of its hidden event")? as Handle;
    let state = handles.next().flatten().unwrap_or(0) as Handle;
    unsafe {
        // Set by the watchdog once it holds the lock. Unnamed: nothing but the handle handed over
        // reaches it.
        let armed = CreateEventW(null(), 1, 0, null());
        if armed.is_null() {
            return Err(format!("event: {}", io::Error::last_os_error()));
        }
        let mut given = vec![dock, armed, hidden];
        if !state.is_null() {
            given.push(state);
        }
        let child = outside_job(&exe, &given, |inherited| {
            let mut line = OsString::from("\"");
            line.push(&exe);
            line.push(format!("\" watch {} {dock_window} \"", inherited[0] as usize));
            line.push(snapshot);
            line.push(format!("\" {} {} {}", inherited[1] as usize, inherited[2] as usize, inherited.get(3).map_or(0, |state| *state as usize)));
            if let Some((dock_exe, ms)) = relaunch {
                line.push(" \"");
                line.push(dock_exe);
                line.push(format!("\" {ms}"));
            }
            line
        })?;
        // Armed, it holds the lock: no older watchdog can restore the taskbar once the dock hides it.
        // The dock's taskbar calls wait for this; an older watchdog holds the lock only until its
        // dock has ended, then only during each try of its restore.
        match WaitForMultipleObjects(2, [armed, child.process].as_ptr(), 0, 10_000) {
            WAIT_OBJECT_0 => Ok(child.pid),
            1 => {
                let mut code = 0;
                GetExitCodeProcess(child.process, &mut code);
                Err(format!("the watchdog exited with {code}"))
            }
            _ => {
                // Left waiting, it would take the lock later and hold it for this dock's life: the
                // next launch could not get it.
                TerminateProcess(child.process, 1);
                Err("not armed after 10 s: an older watchdog still holds the taskbar".into())
            }
        }
    }
}

/// Starts the watchdog as Explorer's child, as if started from the shell, with `handles` of this
/// process (`line` gets their values there). A process starts in its parent's job, and the dock's
/// may end it with the dock (a terminal's, an update trial's) and not let it break away;
/// Explorer's runs the user's apps and outlives the dock. It also takes Explorer's token, which
/// may not open what the dock's can (an elevated dock, a process DACL): so it opens none of these
/// itself.
unsafe fn outside_job(exe: &Path, handles: &[Handle], line: impl FnOnce(&[Handle]) -> OsString) -> Result<ProcessInformation, String> {
    let (_, explorer) = explorer_taskbar(&wide("Shell_TrayWnd")).ok_or("Explorer's taskbar is not running")?;
    let parent = OpenProcess(PROCESS_CREATE_PROCESS | PROCESS_DUP_HANDLE, 0, explorer);
    if parent.is_null() {
        return Err(format!("Explorer: {}", io::Error::last_os_error()));
    }
    let started = child_of(parent, exe, handles, line);
    CloseHandle(parent);
    started
}

/// A handle duplicated into `parent` for its child to inherit; closed there when dropped.
struct InParent(Handle, Handle);

impl Drop for InParent {
    fn drop(&mut self) {
        unsafe { DuplicateHandle(self.0, self.1, null_mut(), null_mut(), 0, 0, DUPLICATE_CLOSE_SOURCE) };
    }
}

unsafe fn child_of(parent: Handle, exe: &Path, handles: &[Handle], line: impl FnOnce(&[Handle]) -> OsString) -> Result<ProcessInformation, String> {
    // A child inherits from its parent: the handles go there first, inheritable, and only these
    // are inherited.
    let mut copies = Vec::new();
    for &handle in handles {
        let mut copy = null_mut();
        if DuplicateHandle(GetCurrentProcess(), handle, parent, &mut copy, 0, 1, DUPLICATE_SAME_ACCESS) == 0 {
            return Err(format!("handle {}: {}", handle as usize, io::Error::last_os_error()));
        }
        copies.push(InParent(parent, copy));
    }
    let inherited: Vec<Handle> = copies.iter().map(|copy| copy.1).collect();
    let mut size = 0;
    InitializeProcThreadAttributeList(null_mut(), 2, 0, &mut size);
    let mut list = vec![0usize; size.div_ceil(size_of::<usize>())];
    let mut startup: StartupInfoEx = zeroed();
    startup.cb = size_of::<StartupInfoEx>() as u32;
    startup.attributes = list.as_mut_ptr().cast();
    let mut child: ProcessInformation = zeroed();
    if InitializeProcThreadAttributeList(startup.attributes, 2, 0, &mut size) == 0 {
        return Err(format!("attributes: {}", io::Error::last_os_error()));
    }
    let created = UpdateProcThreadAttribute(startup.attributes, 0, PROC_THREAD_ATTRIBUTE_PARENT_PROCESS, (&parent as *const Handle).cast(), size_of::<Handle>(), null_mut(), null_mut()) != 0
        && UpdateProcThreadAttribute(startup.attributes, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, inherited.as_ptr().cast(), inherited.len() * size_of::<Handle>(), null_mut(), null_mut()) != 0
        && CreateProcessW(wide(exe).as_ptr(), wide(line(&inherited)).as_mut_ptr(), null(), null(), 1, EXTENDED_STARTUPINFO_PRESENT, null(), wide(exe.parent().unwrap_or(exe)).as_ptr(), &startup, &mut child) != 0;
    let error = io::Error::last_os_error();
    DeleteProcThreadAttributeList(startup.attributes);
    if !created {
        return Err(format!("the watchdog could not start: {error}"));
    }
    CloseHandle(child.thread);
    Ok(child)
}

fn watch(dock: Handle, dock_window: Hwnd, snapshot: &OsStr, armed: Handle, hidden: Handle, state: Handle, relaunch: Option<(&OsStr, u64)>) -> i32 {
    let (lock, dock_pid, identity) = unsafe {
        // One watchdog at a time: an older one that is restoring, or waits on a dock that has
        // ended, goes first. Abandoned by one that was ended, it is taken all the same.
        let lock = CreateMutexW(null(), 0, lock_name(snapshot).as_ptr());
        if !lock.is_null() {
            WaitForSingleObject(lock, INFINITE);
        }
        SetEvent(armed);
        CloseHandle(armed);
        let dock_pid = GetProcessId(dock);
        // Read while the dock, and its window, are there.
        let identity = dock_identity(dock_window, dock_pid);
        // A handle the dock gave of itself: it names that process for good, even once its pid is
        // reused.
        if WaitForSingleObject(dock, INFINITE) != WAIT_OBJECT_0 {
            return 5;
        }
        (lock, dock_pid, identity)
    };
    let (secondaries, bars) = unsafe { given_displays(state) };
    let running = unsafe { let_go_of_bars(&bars) };
    // A dock that never hid the taskbar, or gave it back and saw it hold, has nothing to give back.
    let (code, taken_over) = if unsafe { WaitForSingleObject(hidden, 0) } != WAIT_OBJECT_0 {
        (0, false)
    } else {
        if secondaries {
            unsafe { show_secondaries() };
        }
        let kept = read_snapshot(snapshot);
        // The state byte first: the dock fills it before it hides the taskbar, and a full or failing
        // disk may have kept the state from the snapshot. With neither, the taskbar is given back
        // shown, without auto-hide.
        let state = unsafe { given_state(state) }.or(kept).unwrap_or(0);
        // Repaired holding the lock, before a newer dock may read it: one that finds the taskbar still
        // hidden gives back what it holds.
        let repaired = kept == Some(state) || write_snapshot(snapshot, state);
        match restore(state, dock_pid, dock_window, lock) {
            // Dropped holding the lock: no newer dock has read it yet, as each reads it once its own
            // watchdog holds the lock.
            Restore::Done => (drop_snapshot(snapshot), false),
            // It stays: the next dock gives back this state, not the one it finds.
            Restore::GaveUp => (if repaired { 0 } else { 2 }, false),
            Restore::TakenOver => (0, true),
        }
    };
    // Bars still running as the dock ended mostly end themselves; one ended since without letting go.
    unsafe { let_go_of_bars(&running) };
    if let (false, Some((exe, after))) = (taken_over, relaunch) {
        unsafe {
            if relaunch_due(dock, dock_pid, &identity, &bars, exe, after) {
                start_dock(exe);
            }
        }
    }
    code
}

/// What the dock put in the rest of the memory it shares (`section`, null when it gave none, see
/// SECTION_BYTES): whether it hid Explorer's taskbars on other displays, and the windows of its bars
/// on other displays.
unsafe fn given_displays(section: Handle) -> (bool, Vec<Hwnd>) {
    if section.is_null() {
        return (false, Vec::new());
    }
    let view = MapViewOfFile(section, FILE_MAP_READ, 0, 0, SECTION_BYTES);
    if view.is_null() {
        return (false, Vec::new());
    }
    let bytes = std::slice::from_raw_parts(view, SECTION_BYTES);
    let secondaries = bytes[1] == 1;
    let bars = bytes[4..].chunks_exact(4).map(|window| u32::from_le_bytes([window[0], window[1], window[2], window[3]]) as Hwnd).filter(|&window| window != 0).collect();
    UnmapViewOfFile(view);
    (secondaries, bars)
}

/// The state the dock put in the byte of memory it shares (`section`, null when it gave none):
/// None while it holds none (0xFF, before the dock hid the taskbar and after it gave it back).
unsafe fn given_state(section: Handle) -> Option<u32> {
    if section.is_null() {
        return None;
    }
    let view = MapViewOfFile(section, FILE_MAP_READ, 0, 0, 1);
    if view.is_null() {
        return None;
    }
    let byte = *view as u32;
    UnmapViewOfFile(view);
    (byte <= 3).then_some(byte)
}

/// A snapshot's text as the dock reads it (src/native/taskbar-snapshot.ts, parseTaskbarState, the
/// same rule): one digit 0-3, with spaces, tabs or line breaks around it at most. Anything else, an
/// empty file included, is unknown: None.
fn parse_state(text: &str) -> Option<u32> {
    let mut digits = text.trim_matches([' ', '\t', '\r', '\n']).chars();
    match (digits.next(), digits.next()) {
        (Some(digit @ '0'..='3'), None) => digit.to_digit(10),
        _ => None,
    }
}

/// The state kept in the snapshot; None when it is unknown: missing, unreadable (a directory too)
/// or not as parse_state takes it.
fn read_snapshot(snapshot: &OsStr) -> Option<u32> {
    std::fs::read_to_string(snapshot).ok().as_deref().and_then(parse_state)
}

/// Keeps `state` in the snapshot as the dock does (writeTaskbarState): written to a file beside it
/// and flushed to the disk, then put in its place, so that it is never left empty or cut short.
/// False when the disk refused; the snapshot then keeps what it had.
fn write_snapshot(snapshot: &OsStr, state: u32) -> bool {
    let mut temp = snapshot.to_os_string();
    temp.push(".tmp");
    let written = std::fs::File::create(&temp).and_then(|mut file| {
        file.write_all(state.to_string().as_bytes())?;
        file.sync_all()
    });
    if written.and_then(|()| std::fs::rename(&temp, snapshot)).is_ok() {
        return true;
    }
    let _ = std::fs::remove_file(&temp);
    false
}

fn drop_snapshot(snapshot: &OsStr) -> i32 {
    match std::fs::remove_file(snapshot) {
        Err(error) if error.kind() != ErrorKind::NotFound => 2,
        _ => 0,
    }
}

#[derive(PartialEq)]
enum Restore {
    Done,
    GaveUp,
    TakenOver,
}

/// Gives Explorer's taskbar `state` back and shows it, until it holds them for STABLE in a row.
/// When Explorer ended with the dock (it then keeps the auto-hide it was given, in StuckRects3, and
/// comes back with it), it tries again every RETRY until EXPLORER_WAIT has passed. The lock is let go
/// whenever it waits: a newer dock's watchdog takes it then, arming at once, and this one stops, as
/// that dock may hide the taskbar from then on. Done holding the lock.
fn restore(state: u32, dock_pid: u32, dock_window: Hwnd, lock: Handle) -> Restore {
    let taskbar = taskbar_class();
    let until = Instant::now() + explorer_wait();
    loop {
        let settled = unsafe {
            match explorer_taskbar(&taskbar) {
                Some((tray, _)) => {
                    if !holds(state, &taskbar) {
                        give_back(tray, state, dock_pid, dock_window);
                    }
                    settle(lock, state, &taskbar)
                }
                None if pause(lock) => Settled::Broken,
                None => Settled::TakenOver,
            }
        };
        match settled {
            Settled::Held => return Restore::Done,
            Settled::TakenOver => return Restore::TakenOver,
            Settled::Broken if Instant::now() >= until => return Restore::GaveUp,
            Settled::Broken => {}
        }
    }
}

/// One try on Explorer's taskbar `tray`: removes the dead dock's AppBar, which Explorer still
/// reserves after a crash, gives the taskbar `state`'s auto-hide when it has the other (each
/// ABM_SETSTATE makes Explorer lay its taskbar out again), and shows it when it is hidden, posted:
/// Explorer's busy thread holds up no check.
unsafe fn give_back(tray: Hwnd, state: u32, dock_pid: u32, dock_window: Hwnd) {
    // A window with the dock's handle that another process owns came later.
    let mut owner = 0;
    GetWindowThreadProcessId(dock_window, &mut owner);
    if dock_window != 0 && (owner == 0 || owner == dock_pid) {
        appbar(tray, ABM_REMOVE, dock_window, 0);
    }
    if appbar(tray, ABM_GETSTATE, 0, 0).is_some_and(|now| now as u32 & ABS_AUTOHIDE != state & ABS_AUTOHIDE) {
        appbar(tray, ABM_SETSTATE, 0, state as i64);
    }
    if IsWindowVisible(tray) == 0 {
        ShowWindowAsync(tray, SW_SHOWNA);
    }
}

/// What `SHAppBarMessage` sends Explorer's taskbar, sent to `tray`, the one found (with the dock
/// gone, the first `Shell_TrayWnd` is Explorer's, which `SHAppBarMessage` finds too): its answer,
/// or None when it gave none (gone, hung, or 10 s passed).
unsafe fn appbar(tray: Hwnd, message: u32, window: Hwnd, lparam: i64) -> Option<usize> {
    let command = AppBarCommand {
        data: AppBarData { size: size_of::<AppBarData>() as u32, window: window as u32, message: 0, edge: 0, rect: [0; 4], lparam },
        message,
        padding: 0,
        output: 0,
        process: std::process::id(),
        padding_end: 0,
    };
    let copy = CopyData { kind: 0, size: size_of::<AppBarCommand>() as u32, data: (&raw const command).cast() };
    let mut answer = 0;
    (SendMessageTimeoutW(tray, WM_COPYDATA, window as usize, (&raw const copy) as isize, SMTO_ABORTIFHUNG, 10_000, &mut answer) != 0).then_some(answer)
}

/// Explorer's taskbar has `state`'s auto-hide, as Explorer answers, and shows: visible and, unless
/// it auto-hides (it then slides off), inside its monitor. Only auto-hide is compared: Windows no
/// longer reports always-on-top, which its taskbar always is.
unsafe fn holds(state: u32, taskbar: &[u16]) -> bool {
    let Some((tray, _)) = explorer_taskbar(taskbar) else { return false };
    let autohide = state & ABS_AUTOHIDE != 0;
    appbar(tray, ABM_GETSTATE, 0, 0).is_some_and(|now| (now as u32 & ABS_AUTOHIDE != 0) == autohide) && IsWindowVisible(tray) != 0 && (autohide || on_monitor(tray))
}

/// `window` lies inside the monitor it is on.
unsafe fn on_monitor(window: Hwnd) -> bool {
    let mut rect = [0; 4];
    let mut info: MonitorInfo = zeroed();
    info.size = size_of::<MonitorInfo>() as u32;
    GetWindowRect(window, &mut rect) != 0
        && GetMonitorInfoW(MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST), &mut info) != 0
        && rect[2] > rect[0]
        && rect[3] > rect[1]
        && rect[0] >= info.monitor[0]
        && rect[1] >= info.monitor[1]
        && rect[2] <= info.monitor[2]
        && rect[3] <= info.monitor[3]
}

enum Settled {
    Held,
    Broken,
    TakenOver,
}

/// Checks every SAMPLE, without the lock, that Explorer's taskbar holds `state` and shows: Held once
/// it has for STABLE, Broken as soon as it does not, TakenOver when a newer dock's watchdog took the
/// lock meanwhile.
unsafe fn settle(lock: Handle, state: u32, taskbar: &[u16]) -> Settled {
    if !lock.is_null() {
        ReleaseMutex(lock);
    }
    let since = Instant::now();
    let held = loop {
        std::thread::sleep(SAMPLE);
        if !holds(state, taskbar) {
            break false;
        }
        if since.elapsed() >= STABLE {
            break true;
        }
    };
    if !lock.is_null() && WaitForSingleObject(lock, 0) != WAIT_OBJECT_0 {
        return Settled::TakenOver;
    }
    if held {
        Settled::Held
    } else {
        Settled::Broken
    }
}

/// Waits RETRY without the lock; false when a newer dock's watchdog took it meanwhile: it holds it
/// for its dock's life, or held it and has ended.
unsafe fn pause(lock: Handle) -> bool {
    if lock.is_null() {
        std::thread::sleep(RETRY);
        return true;
    }
    ReleaseMutex(lock);
    std::thread::sleep(RETRY);
    WaitForSingleObject(lock, 0) == WAIT_OBJECT_0
}

/// The class and title of the dock's window, while the dock owns it: another dock's window has the
/// same (main.tsx finds a running dock by its title as well).
unsafe fn dock_identity(window: Hwnd, dock_pid: u32) -> Option<(Vec<u16>, Vec<u16>)> {
    let mut owner = 0;
    if window == 0 || GetWindowThreadProcessId(window, &mut owner) == 0 || owner != dock_pid {
        return None;
    }
    let (mut class, mut title) = ([0u16; 256], [0u16; 256]);
    let class_length = GetClassNameW(window, class.as_mut_ptr(), 256) as usize;
    let title_length = GetWindowTextW(window, title.as_mut_ptr(), 256) as usize;
    (class_length > 0 && title_length > 0).then(|| (class[..=class_length].to_vec(), title[..=title_length].to_vec()))
}

/// Another process has a window like the dock's, not one of the dock's `bars` on other displays:
/// another dock runs.
unsafe fn other_dock(identity: &Option<(Vec<u16>, Vec<u16>)>, dock_pid: u32, bars: &[Hwnd]) -> bool {
    let Some((class, title)) = identity else { return false };
    let mut window = 0;
    loop {
        window = FindWindowExW(0, window, class.as_ptr(), title.as_ptr());
        if window == 0 {
            return false;
        }
        let mut pid = 0;
        GetWindowThreadProcessId(window, &mut pid);
        if pid != dock_pid && !bars.contains(&window) {
            return true;
        }
    }
}

/// Exit codes of a crash, as against an end the user or Windows chose: an exit (0), Task Manager's
/// End task and taskkill (1), Stop-Process (0xFFFFFFFF), Ctrl+C (0xC000013A) and Windows ending a
/// hung app (0xCFFFFFFF) are none of them. Bun's crash handler exits 3 (it takes an access
/// violation, in native code or through FFI, for a panic), process.abort() 134; 7 is an error the
/// dock's handler of uncaught errors could not handle (services/error-log.ts). The rest are
/// exceptions and fail-fasts that no handler catches: a Rust panic in native code aborts with
/// 0xC0000409.
fn crashed(code: u32) -> bool {
    matches!(
        code,
        3 | 7
            | 134
            | 0x8000_0003 // breakpoint
            | 0xC000_0005 // access violation
            | 0xC000_001D // illegal instruction
            | 0xC000_00FD // stack overflow
            | 0xC000_0374 // heap corruption
            | 0xC000_0409 // fail-fast
            | 0xC000_041D // exception in a window procedure called by Windows
            | 0xC000_0602 // fail-fast exception
    )
}

/// Whether the dock crashed after more than `after` ms (a quicker crash would only come again),
/// with no other dock running (its own `bars` on other displays are none), no update on trial
/// (Tarve's rollback watchdog starts the build it keeps) and the session not ending.
unsafe fn relaunch_due(dock: Handle, dock_pid: u32, identity: &Option<(Vec<u16>, Vec<u16>)>, bars: &[Hwnd], exe: &OsStr, after: u64) -> bool {
    let mut code = 0;
    GetExitCodeProcess(dock, &mut code);
    let (mut created, mut ended, mut kernel, mut user) = (0, 0, 0, 0);
    GetProcessTimes(dock, &mut created, &mut ended, &mut kernel, &mut user);
    let mut trial = exe.to_os_string();
    trial.push(".update-trial");
    crashed(code)
        && ended.saturating_sub(created) / 10_000 > after
        && GetSystemMetrics(SM_SHUTTINGDOWN) == 0
        && !other_dock(identity, dock_pid, bars)
        && !Path::new(&trial).exists()
}

/// Starts the dock's exe as a click on it does: with this process's token, Explorer's (see
/// outside_job), never an elevated dock's; with the user's own environment, not the one the dock
/// had; from its folder, with no arguments; and owing nothing to this process, which exits next.
unsafe fn start_dock(exe: &OsStr) {
    let mut token = null_mut();
    let mut environment = null_mut();
    if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY | TOKEN_DUPLICATE | TOKEN_IMPERSONATE, &mut token) != 0 {
        CreateEnvironmentBlock(&mut environment, token, 0);
        CloseHandle(token);
    }
    // A STARTUPINFOW: StartupInfoEx without its attribute list.
    let mut startup: StartupInfoEx = zeroed();
    startup.cb = (size_of::<StartupInfoEx>() - size_of::<*mut c_void>()) as u32;
    let mut child: ProcessInformation = zeroed();
    let mut line = OsString::from("\"");
    line.push(exe);
    line.push("\"");
    let path = Path::new(exe);
    if CreateProcessW(wide(exe).as_ptr(), wide(line).as_mut_ptr(), null(), null(), 0, CREATE_UNICODE_ENVIRONMENT, environment, wide(path.parent().unwrap_or(path)).as_ptr(), &startup, &mut child) != 0 {
        CloseHandle(child.thread);
        CloseHandle(child.process);
    }
    if !environment.is_null() {
        DestroyEnvironmentBlock(environment);
    }
}

fn arg<T: std::str::FromStr>(args: &[OsString], index: usize) -> Option<T> {
    args.get(index)?.to_str()?.parse().ok()
}

/// `<dock exe> <ms>` from `index` on: None when malformed, Some(None) when there are none.
fn relaunch_arg(args: &[OsString], index: usize) -> Option<Option<(&OsStr, u64)>> {
    if args.len() == index {
        return Some(None);
    }
    Some(Some((args.get(index)?.as_os_str(), arg(args, index + 1)?)))
}

fn main() {
    let args: Vec<OsString> = std::env::args_os().skip(1).collect();
    let code = match args.first().and_then(|mode| mode.to_str()) {
        Some("launch") if matches!(args.len(), 3 | 5) => match (arg(&args, 1), relaunch_arg(&args, 3)) {
            (Some(window), Some(relaunch)) => {
                let (code, text) = match launch(window, &args[2], relaunch) {
                    Ok(watchdog) => (0, watchdog.to_string()),
                    Err(error) => (1, error),
                };
                let _ = writeln!(io::stdout(), "{text}");
                code
            }
            _ => 4,
        },
        Some("watch") if matches!(args.len(), 7 | 9) => match (arg::<usize>(&args, 1), arg(&args, 2), arg::<usize>(&args, 4), arg::<usize>(&args, 5), arg::<usize>(&args, 6), relaunch_arg(&args, 7)) {
            (Some(dock), Some(window), Some(armed), Some(hidden), Some(state), Some(relaunch)) => watch(dock as Handle, window, &args[3], armed as Handle, hidden as Handle, state as Handle, relaunch),
            _ => 4,
        },
        _ => 4,
    };
    std::process::exit(code);
}
