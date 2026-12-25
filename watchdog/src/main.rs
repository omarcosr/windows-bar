//! The dock's taskbar watchdog: gives Windows' taskbar back when the dock ends without doing it
//! itself (killed, crashed, its job ended). Started by src/native/watchdog.ts.
//!
//!   windowsbar-watchdog launch <dock window> <snapshot>
//!     Run and awaited by the dock, which puts a handle of itself into it and writes its value to
//!     its stdin: starts `watch` outside the dock's job, then exits 0 printing its pid once it is
//!     armed, or exits 1 printing why it is not.
//!   windowsbar-watchdog watch <dock handle> <dock window> <snapshot> <armed event handle>
//!     Started by `launch` with the handles it names: waits for the dock to end, then removes its
//!     AppBar and restores the taskbar state kept in the snapshot. A normal exit gives the taskbar
//!     back and deletes the snapshot: then it does nothing.
#![windows_subsystem = "windows"]

use std::ffi::{c_void, OsStr, OsString};
use std::io::{self, ErrorKind, Write};
use std::mem::{size_of, zeroed};
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use std::ptr::{null, null_mut};
use std::time::Duration;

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
const PROC_THREAD_ATTRIBUTE_PARENT_PROCESS: usize = 0x0002_0000;
const PROC_THREAD_ATTRIBUTE_HANDLE_LIST: usize = 0x0002_0002;
const ABM_REMOVE: u32 = 1;
const ABM_SETSTATE: u32 = 10;
const SW_SHOWNA: i32 = 8;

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

#[repr(C)]
struct AppBarData {
    size: u32,
    window: Hwnd,
    message: u32,
    edge: u32,
    rect: [i32; 4],
    lparam: isize,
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
    fn CreateEventW(attributes: *const c_void, manual_reset: i32, signaled: i32, name: *const u16) -> Handle;
    fn SetEvent(event: Handle) -> i32;
    fn WaitForSingleObject(handle: Handle, ms: u32) -> u32;
    fn WaitForMultipleObjects(count: u32, handles: *const Handle, all: i32, ms: u32) -> u32;
    fn CloseHandle(handle: Handle) -> i32;
}

#[link(name = "user32")]
extern "system" {
    fn FindWindowExW(parent: Hwnd, after: Hwnd, class: *const u16, title: *const u16) -> Hwnd;
    fn GetWindowThreadProcessId(window: Hwnd, pid: *mut u32) -> u32;
    fn IsWindowVisible(window: Hwnd) -> i32;
    fn ShowWindow(window: Hwnd, command: i32) -> i32;
}

#[link(name = "shell32")]
extern "system" {
    fn SHAppBarMessage(message: u32, data: *mut AppBarData) -> usize;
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

/// Explorer's taskbar and its process. The dock has a Shell_TrayWnd of its own (tray-host.ts).
fn explorer_taskbar() -> Option<(Hwnd, u32)> {
    let class = wide("Shell_TrayWnd");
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

/// Held by a watchdog for as long as it runs; one per snapshot, so a test's never meets the dock's.
/// Only watchdogs open it, all with Explorer's token: each may, whatever its dock's.
fn lock_name(snapshot: &OsStr) -> Vec<u16> {
    let path = snapshot.to_string_lossy().to_lowercase();
    let hash = path.bytes().fold(0xcbf2_9ce4_8422_2325u64, |hash, byte| (hash ^ byte as u64).wrapping_mul(0x100_0000_01b3));
    wide(format!("Local\\WindowsBar.TaskbarWatchdog.{hash:016x}"))
}

fn launch(dock_window: Hwnd, snapshot: &OsStr) -> Result<u32, String> {
    let exe = std::env::current_exe().map_err(|error| error.to_string())?;
    let mut text = String::new();
    io::stdin().read_line(&mut text).map_err(|error| error.to_string())?;
    let dock = text.trim().parse::<usize>().map_err(|_| "the dock gave no handle of itself")? as Handle;
    unsafe {
        // Set by the watchdog once it holds the lock. Unnamed: nothing but the handle handed over
        // reaches it.
        let armed = CreateEventW(null(), 1, 0, null());
        if armed.is_null() {
            return Err(format!("event: {}", io::Error::last_os_error()));
        }
        let child = outside_job(&exe, &[dock, armed], |inherited| {
            let mut line = OsString::from("\"");
            line.push(&exe);
            line.push(format!("\" watch {} {dock_window} \"", inherited[0] as usize));
            line.push(snapshot);
            line.push(format!("\" {}", inherited[1] as usize));
            line
        })?;
        // Armed, it holds the lock: no older watchdog can restore the taskbar once the dock hides it.
        // The dock's taskbar calls wait for this; an older watchdog holds the lock only until its
        // dock has ended and its restore is done.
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
    let (_, explorer) = explorer_taskbar().ok_or("Explorer's taskbar is not running")?;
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

fn watch(dock: Handle, dock_window: Hwnd, snapshot: &OsStr, armed: Handle) -> i32 {
    let dock_pid = unsafe {
        // One watchdog at a time: an older one that is restoring, or waits on a dock that has
        // ended, goes first. Abandoned by one that was ended, it is taken all the same.
        let lock = CreateMutexW(null(), 0, lock_name(snapshot).as_ptr());
        if !lock.is_null() {
            WaitForSingleObject(lock, INFINITE);
        }
        SetEvent(armed);
        CloseHandle(armed);
        // A handle the dock gave of itself: it names that process for good, even once its pid is
        // reused.
        if WaitForSingleObject(dock, INFINITE) != WAIT_OBJECT_0 {
            return 5;
        }
        GetProcessId(dock)
    };
    let text = match std::fs::read_to_string(snapshot) {
        Ok(text) => text,
        // A normal exit gave the taskbar back and deleted the snapshot.
        Err(error) if error.kind() == ErrorKind::NotFound => return 0,
        Err(_) => return 2,
    };
    let Ok(state @ 0..=3) = text.trim().parse::<u32>() else { return 3 };
    restore(state, dock_pid, dock_window);
    // The snapshot stays: the next dock gives back this state, not the one it finds.
    0
}

fn restore(state: u32, dock_pid: u32, dock_window: Hwnd) {
    unsafe {
        let mut data: AppBarData = zeroed();
        data.size = size_of::<AppBarData>() as u32;
        // Explorer still reserves the dead dock's strip; a window with its handle that another
        // process owns came later.
        let mut owner = 0;
        GetWindowThreadProcessId(dock_window, &mut owner);
        if dock_window != 0 && (owner == 0 || owner == dock_pid) {
            data.window = dock_window;
            SHAppBarMessage(ABM_REMOVE, &mut data);
            data.window = 0;
        }
        data.lparam = state as isize;
        SHAppBarMessage(ABM_SETSTATE, &mut data);
        // Explorer hides its taskbar once more a moment after auto-hide goes off (see
        // DockWindow.settleTaskbar), so it is shown until that has passed.
        for step in 0..=18 {
            if let Some((tray, _)) = explorer_taskbar() {
                if IsWindowVisible(tray) == 0 {
                    ShowWindow(tray, SW_SHOWNA);
                }
            }
            if step < 18 {
                std::thread::sleep(Duration::from_millis(50));
            }
        }
    }
}

fn arg<T: std::str::FromStr>(args: &[OsString], index: usize) -> Option<T> {
    args.get(index)?.to_str()?.parse().ok()
}

fn main() {
    let args: Vec<OsString> = std::env::args_os().skip(1).collect();
    let code = match args.first().and_then(|mode| mode.to_str()) {
        Some("launch") if args.len() == 3 => match arg(&args, 1) {
            Some(window) => {
                let (code, text) = match launch(window, &args[2]) {
                    Ok(watchdog) => (0, watchdog.to_string()),
                    Err(error) => (1, error),
                };
                let _ = writeln!(io::stdout(), "{text}");
                code
            }
            _ => 4,
        },
        Some("watch") if args.len() == 5 => match (arg::<usize>(&args, 1), arg(&args, 2), arg::<usize>(&args, 4)) {
            (Some(dock), Some(window), Some(armed)) => watch(dock as Handle, window, &args[3], armed as Handle),
            _ => 4,
        },
        _ => 4,
    };
    std::process::exit(code);
}
