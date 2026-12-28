import type * as ffi from "./ffi";
import type { Pointer } from "./ffi";

/**
 * Shell icons, the lookups behind a window's app identity (its AppUserModelID, the program behind
 * an ID, the program's name), apps' jump lists, and the loop of the worker that reads them off the
 * dock's thread (services/shell-worker.ts). The worker loads this file's source text, so it imports
 * nothing but types: the native calls come in as a ShellFfi (shell-here.ts makes the dock's own).
 */

/** The native calls the factories make: ./ffi on the dock's thread; bun:ffi in the worker. */
export interface ShellFfi {
  dlopen: typeof ffi.dlopen;
  CFunction: typeof ffi.CFunction;
  JSCallback: typeof ffi.JSCallback;
  read: typeof ffi.read;
  ptr: typeof ffi.ptr;
  toArrayBuffer: typeof ffi.toArrayBuffer;
  FfiUnsupported: typeof ffi.FfiUnsupported;
}

export type Pixels = { width: number; height: number; rgba: Uint8Array };

/** COM on the calling thread: its apartment, vtable calls and the strings COM hands out. */
export function comHelpers(f: ShellFfi) {
  const ole32 = f.dlopen("ole32.dll", {
    CoInitializeEx: { args: ["ptr", "u32"], returns: "i32" },
    CoCreateInstance: { args: ["ptr", "ptr", "u32", "ptr", "ptr"], returns: "i32" },
    CoTaskMemFree: { args: ["ptr"], returns: "void" },
    PropVariantClear: { args: ["ptr"], returns: "i32" },
  }).symbols;
  let ready = false;
  /** The thread joins a single-threaded apartment once: the shell's objects belong to the thread that made them. */
  function ensureCom() {
    if (ready) return;
    ole32.CoInitializeEx(null, 2 /* COINIT_APARTMENTTHREADED */);
    ready = true;
  }
  const calls = new Map<string, (...args: unknown[]) => number>();
  /** Calls slot `index` of a COM object's vtable; `args` are the FFI types after `this`. */
  function vcall(obj: Pointer, index: number, args: string[], ...values: unknown[]): number {
    const fn = f.read.ptr(f.read.ptr(obj, 0)!, index * 8)!;
    const key = `${fn}:${args.join(",")}`;
    let call = calls.get(key);
    if (!call) {
      call = new f.CFunction({ ptr: fn, args: ["ptr", ...args] as never, returns: "i32" }) as never;
      calls.set(key, call!);
    }
    return call!(obj, ...values);
  }
  function guid(s: string) {
    const h = s.replace(/[{}-]/g, "");
    const b = new Uint8Array(16);
    const v = new DataView(b.buffer);
    v.setUint32(0, parseInt(h.slice(0, 8), 16), true);
    v.setUint16(4, parseInt(h.slice(8, 12), 16), true);
    v.setUint16(6, parseInt(h.slice(12, 16), 16), true);
    for (let i = 0; i < 8; i++) b[8 + i] = parseInt(h.slice(16 + i * 2, 18 + i * 2), 16);
    return b;
  }
  /** A PROPERTYKEY: its format id and property id. */
  const pkey = (fmtid: string, pid: number) => new Uint8Array([...guid(fmtid), pid & 0xff, (pid >> 8) & 0xff, 0, 0]);
  /** A UTF-16 buffer the caller filled, up to its terminator. */
  const wideText = (buffer: Uint8Array) => Buffer.from(buffer.buffer, 0, buffer.length).toString("utf16le").replace(/\0.*$/s, "");
  function wideAt(address: Pointer): string {
    let length = 0;
    while (length < 4096 && f.read.u16(address, length * 2) !== 0) length++;
    return length ? Buffer.from(f.toArrayBuffer(address, 0, length * 2)).toString("utf16le") : "";
  }
  function takeWide(address: Pointer): string {
    try {
      return wideAt(address);
    } finally {
      ole32.CoTaskMemFree(address);
    }
  }
  return { ole32, ensureCom, vcall, release: (obj: Pointer) => void vcall(obj, 2, []), guid, pkey, wideText, wideAt, takeWide };
}
export type Com = ReturnType<typeof comHelpers>;

/**
 * Shell icons (.exe/.dll/.lnk/shell:) at an exact pixel size, as the shell renders them for that
 * size, so the GPU draws the pixels 1:1. Tarve's `<Image src="x.exe">` loads the 256 px jumbo icon
 * and the GPU shrinks it to ~32 px without mipmaps, which leaves the edges jagged.
 */
export function shellIcons(f: ShellFfi, com: Com) {
  const { read } = f;
  const shell32 = f.dlopen("shell32.dll", {
    SHGetFileInfoW: { args: ["ptr", "u32", "ptr", "u32", "u32"], returns: "u64" },
    SHGetImageList: { args: ["i32", "ptr", "ptr"], returns: "i32" },
    SHParseDisplayName: { args: ["ptr", "ptr", "ptr", "u32", "ptr"], returns: "i32" },
    SHCreateItemFromParsingName: { args: ["ptr", "ptr", "ptr", "ptr"], returns: "i32" },
    SHSimpleIDListFromPath: { args: ["ptr"], returns: "ptr" },
    SHCreateItemFromIDList: { args: ["ptr", "ptr", "ptr"], returns: "i32" },
  }).symbols;
  const gdi32 = f.dlopen("gdi32.dll", {
    GetObjectW: { args: ["ptr", "i32", "ptr"], returns: "i32" },
    GetDIBits: { args: ["ptr", "ptr", "u32", "u32", "ptr", "ptr", "u32"], returns: "i32" },
    DeleteObject: { args: ["ptr"], returns: "i32" },
  }).symbols;
  const user32 = f.dlopen("user32.dll", {
    DestroyIcon: { args: ["ptr"], returns: "i32" },
    GetIconInfo: { args: ["ptr", "ptr"], returns: "i32" },
    GetDC: { args: ["ptr"], returns: "ptr" },
    ReleaseDC: { args: ["ptr", "ptr"], returns: "i32" },
    PrivateExtractIconsW: { args: ["ptr", "i32", "i32", "i32", "ptr", "ptr", "u32", "u32"], returns: "u32" },
  }).symbols;
  const kernel32 = f.dlopen("kernel32.dll", {
    LoadLibraryExW: { args: ["ptr", "ptr", "u32"], returns: "ptr" },
    FreeLibrary: { args: ["ptr"], returns: "i32" },
    EnumResourceNamesW: { args: ["ptr", "ptr", "function", "ptr"], returns: "i32" },
    FindResourceW: { args: ["ptr", "ptr", "ptr"], returns: "ptr" },
    LoadResource: { args: ["ptr", "ptr"], returns: "ptr" },
    LockResource: { args: ["ptr"], returns: "ptr" },
    SizeofResource: { args: ["ptr", "ptr"], returns: "u32" },
    ExpandEnvironmentStringsW: { args: ["ptr", "ptr", "u32"], returns: "u32" },
  }).symbols;

  const SHGFI_SYSICONINDEX = 0x4000;
  const SHGFI_PIDL = 0x8;
  const SHIL_LARGE = 0;
  const SHIL_SMALL = 1;
  const SHIL_EXTRALARGE = 2;
  const SHIL_JUMBO = 4;
  const ILD_TRANSPARENT = 1;
  const IID_IImageList = com.guid("46EB5926-582E-4017-9FDF-E8998DAA0950");
  const IID_IShellItemImageFactory = com.guid("BCC18B79-BA16-442F-80C4-8A59C30C463B");
  const SIIGBF_ICONONLY = 0x4;
  const SIIGBF_THUMBNAILONLY = 0x8;

  /** A bitmap's pixels as 32 bpp top-down BGRA through GetDIBits, or null. */
  function dibPixels(dc: Pointer, hbm: Pointer, width: number, height: number) {
    const bmi = new Uint8Array(40 + 1024);
    const v = new DataView(bmi.buffer);
    v.setUint32(0, 40, true);
    v.setInt32(4, width, true);
    v.setInt32(8, -height, true);
    v.setUint16(12, 1, true);
    v.setUint16(14, 32, true);
    const px = new Uint8Array(width * height * 4);
    return gdi32.GetDIBits(dc, hbm, 0, height, px, bmi, 0) ? px : null;
  }

  /** Reads a 32 bpp DIB as RGBA. The image factory hands icons out with straight (not premultiplied) alpha. */
  function bitmapRgba(hbm: Pointer): Pixels | null {
    const bm = new Uint8Array(32);
    if (!gdi32.GetObjectW(hbm, 32, bm)) return null;
    const bv = new DataView(bm.buffer);
    const width = bv.getInt32(4, true);
    const height = Math.abs(bv.getInt32(8, true));
    if (width <= 0 || height <= 0 || width > 1024 || height > 1024) return null;
    const dc = user32.GetDC(null) as Pointer;
    let px: Uint8Array | null;
    try {
      px = dibPixels(dc, hbm, width, height);
    } finally {
      user32.ReleaseDC(null, dc);
    }
    if (!px) return null;
    let anyAlpha = false;
    for (let i = 3; i < px.length; i += 4) if (px[i]) { anyAlpha = true; break; }
    const rgba = new Uint8Array(px.length);
    for (let o = 0; o < px.length; o += 4) {
      rgba[o] = px[o + 2]!;
      rgba[o + 1] = px[o + 1]!;
      rgba[o + 2] = px[o]!;
      rgba[o + 3] = anyAlpha ? px[o + 3]! : 255;
    }
    return { width, height, rgba };
  }

  /** An icon handle's pixels as RGBA, read through GDI (as tray-host.ts's iconPixels reads them). */
  function iconRgba(hicon: Pointer): Pixels | null {
    if (!hicon) return null;
    const info = new Uint8Array(32);
    if (!user32.GetIconInfo(hicon, info)) return null;
    const iv = new DataView(info.buffer);
    // GDI handles are sign-extended to 64 bits, past what a JS number holds exactly; the low 32 bits are the handle.
    const mask = Number(iv.getBigUint64(16, true) & 0xffffffffn) as Pointer;
    const color = Number(iv.getBigUint64(24, true) & 0xffffffffn) as Pointer;
    try {
      const bm = new Uint8Array(32);
      if (!gdi32.GetObjectW(color || mask, 32, bm)) return null;
      const bv = new DataView(bm.buffer);
      const width = bv.getInt32(4, true);
      let height = bv.getInt32(8, true);
      if (!color) height /= 2;
      if (width <= 0 || height <= 0 || width > 256 || height > 256) return null;
      const dc = user32.GetDC(null) as Pointer;
      try {
        const maskPx = mask ? dibPixels(dc, mask, width, color ? height : height * 2) : null;
        const colorPx = color ? dibPixels(dc, color, width, height) : maskPx?.subarray(width * height * 4);
        if (!colorPx) return null;
        const rgba = new Uint8Array(width * height * 4);
        let anyAlpha = false;
        for (let i = 3; i < colorPx.length; i += 4) if (colorPx[i]) { anyAlpha = true; break; }
        for (let i = 0; i < width * height; i++) {
          const o = i * 4;
          rgba[o] = colorPx[o + 2]!;
          rgba[o + 1] = colorPx[o + 1]!;
          rgba[o + 2] = colorPx[o]!;
          rgba[o + 3] = anyAlpha ? colorPx[o + 3]! : maskPx && maskPx[o] ? 0 : 255;
        }
        return { width, height, rgba };
      } finally {
        user32.ReleaseDC(null, dc);
      }
    } finally {
      if (mask) gdi32.DeleteObject(mask);
      if (color) gdi32.DeleteObject(color);
    }
  }

  /**
   * The icon the shell itself draws for `path` (exe, lnk, shell:AppsFolder\\<AUMID>) at `size` px,
   * through IShellItemImageFactory: the path Explorer, Start and the taskbar use. It picks the icon
   * frame (or the Store app's targetsize asset) for the size and scales it with the shell's own filter.
   */
  function factoryIcon(path: string, size: number): Pixels | null {
    const group = iconGroupIndex(path);
    return group > 0 ? extractedIcon(path, group, size) : factoryImage(path, size);
  }

  const RT_ICON = 3;
  const RT_GROUP_ICON = 14;
  const LOAD_LIBRARY_AS_DATAFILE = 0x2;
  const LOAD_LIBRARY_AS_IMAGE_RESOURCE = 0x20;
  const groupIndexes = new Map<string, number>();
  let groupCallback: InstanceType<ShellFfi["JSCallback"]> | null = null;
  let groupSeen = 0;
  let groupFound = -1;

  /**
   * Index of the icon group the taskbar draws for an .exe or .dll: the first intact one.
   * Bun's `--windows-icon` leaves Bun's own group first, its single "256 px" entry now pointing at
   * the app's 16 px frame (their RT_ICON ids collide), so the frame no longer has the entry's size.
   * The shell's extraction (index 0) upscales that 16 px frame; the taskbar skips the group and
   * draws the app's own one. 0 for every well-formed file.
   */
  function iconGroupIndex(path: string): number {
    if (!/\.(exe|dll)$/i.test(path)) return 0;
    const key = path.toLowerCase();
    const cached = groupIndexes.get(key);
    if (cached !== undefined) return cached;
    let index = 0;
    const module = kernel32.LoadLibraryExW(Buffer.from(`${path}\0`, "utf16le"), null, LOAD_LIBRARY_AS_DATAFILE | LOAD_LIBRARY_AS_IMAGE_RESOURCE) as Pointer | null;
    if (module) {
      try {
        groupCallback ??= new f.JSCallback(
          (mod: Pointer, _type: Pointer, name: Pointer) => {
            if (groupIntact(mod, name)) {
              groupFound = groupSeen;
              return 0;
            }
            groupSeen++;
            return 1;
          },
          { args: ["ptr", "ptr", "ptr", "ptr"], returns: "i32" },
        );
        groupSeen = 0;
        groupFound = -1;
        kernel32.EnumResourceNamesW(module, RT_GROUP_ICON, groupCallback.ptr, null);
        if (groupFound > 0) index = groupFound;
      } finally {
        kernel32.FreeLibrary(module);
      }
    }
    groupIndexes.set(key, index);
    return index;
  }

  /** Every frame of icon group `name` exists with the byte size its directory entry gives. */
  function groupIntact(mod: Pointer, name: Pointer): boolean {
    const k = kernel32;
    const info = k.FindResourceW(mod, name, RT_GROUP_ICON) as Pointer | null;
    const dir = info ? (k.LockResource(k.LoadResource(mod, info)) as Pointer | null) : null;
    if (!info || !dir) return false;
    const size = k.SizeofResource(mod, info) as number;
    const count = read.u16(dir, 4);
    if (!count || 6 + count * 14 > size) return false;
    for (let i = 0; i < count; i++) {
      const entry = 6 + i * 14;
      const frame = k.FindResourceW(mod, read.u16(dir, entry + 12), RT_ICON) as Pointer | null;
      if (!frame || k.SizeofResource(mod, frame) !== read.u32(dir, entry + 8)) return false;
    }
    return true;
  }

  /** Icon group `index` of an .exe/.dll at `size` px, the frame picked by user32 as for any icon resource. */
  function extractedIcon(path: string, index: number, size: number): Pixels | null {
    const handle = new BigUint64Array(1);
    const id = new Uint32Array(1);
    const count = user32.PrivateExtractIconsW(Buffer.from(`${path}\0`, "utf16le"), index, size, size, new Uint8Array(handle.buffer), new Uint8Array(id.buffer), 1, 0);
    if (!count || count === 0xffffffff || !handle[0]) return null;
    try {
      return iconRgba(Number(handle[0]));
    } finally {
      user32.DestroyIcon(Number(handle[0]));
    }
  }

  /**
   * The shell item of `path` as `iid`, or 0. A path that is gone (a jump list's recent document)
   * cannot be parsed; it gets a simple item, a plain file of that name, which the shell draws with
   * its file type's icon, as its own jump list draws the entry.
   */
  function shellItem(path: string, iid: Uint8Array): number {
    const text = Buffer.from(`${path}\0`, "utf16le");
    const out = new BigUint64Array(1);
    if (shell32.SHCreateItemFromParsingName(text, null, iid, new Uint8Array(out.buffer)) === 0 && out[0]) return Number(out[0]);
    if (!/^([a-z]:\\|\\\\)/i.test(path)) return 0;
    const pidl = shell32.SHSimpleIDListFromPath(text) as Pointer | null;
    if (!pidl) return 0;
    try {
      return shell32.SHCreateItemFromIDList(pidl, iid, new Uint8Array(out.buffer)) === 0 ? Number(out[0]) : 0;
    } finally {
      com.ole32.CoTaskMemFree(pidl);
    }
  }

  function factoryImage(path: string, size: number, flags = SIIGBF_ICONONLY): Pixels | null {
    com.ensureCom();
    const factory = shellItem(path, IID_IShellItemImageFactory);
    if (!factory) return null;
    const out = new BigUint64Array(1);
    try {
      const dims = BigInt(size) | (BigInt(size) << 32n);
      // IShellItemImageFactory::GetImage(SIZE by value, flags, HBITMAP*): slot 3.
      if (com.vcall(factory, 3, ["u64", "u32", "ptr"], dims, flags, new Uint8Array(out.buffer)) !== 0 || !out[0]) return null;
      // GDI handles are sign-extended; the low 32 bits are the handle.
      const hbm = Number(out[0] & 0xffffffffn);
      try {
        return bitmapRgba(hbm);
      } finally {
        gdi32.DeleteObject(hbm);
      }
    } finally {
      com.release(factory);
    }
  }

  const lists = new Map<number, Pointer | null>();
  const getIcons = new Map<number, (self: Pointer, i: number, flags: number, out: Uint8Array) => number>();

  function imageList(kind: number) {
    if (lists.has(kind)) return lists.get(kind)!;
    com.ensureCom();
    const out = new BigUint64Array(1);
    const ok = shell32.SHGetImageList(kind, IID_IImageList, new Uint8Array(out.buffer)) === 0 && out[0] !== 0n;
    const list = ok ? Number(out[0]) : null;
    lists.set(kind, list);
    if (list) {
      // IImageList::GetIcon is the 11th vtable slot (IUnknown's 3, then Add … Remove).
      const fn = read.ptr(read.ptr(list, 0)!, 10 * 8)!;
      try {
        const call = new f.CFunction({ ptr: fn, args: ["ptr", "i32", "u32", "ptr"], returns: "i32" });
        getIcons.set(kind, call as unknown as (self: Pointer, i: number, flags: number, out: Uint8Array) => number);
      } catch (error) {
        if (!(error instanceof f.FfiUnsupported)) throw error;
        lists.set(kind, null);
        return null;
      }
    }
    return list;
  }

  function systemIndex(path: string): number {
    const sfi = new Uint8Array(696);
    const text = Buffer.from(`${path}\0`, "utf16le");
    // shell:AppsFolder\<AUMID> (Store apps such as Settings) is no file path: go through its PIDL.
    if (/^shell:/i.test(path)) {
      com.ensureCom();
      const out = new BigUint64Array(1);
      if (shell32.SHParseDisplayName(f.ptr(text), null, new Uint8Array(out.buffer), 0, null) !== 0 || !out[0]) return -1;
      const pidl = Number(out[0]);
      try {
        if (!shell32.SHGetFileInfoW(pidl, 0, sfi, sfi.length, SHGFI_SYSICONINDEX | SHGFI_PIDL)) return -1;
      } finally {
        com.ole32.CoTaskMemFree(pidl);
      }
      return new DataView(sfi.buffer).getInt32(8, true);
    }
    if (!shell32.SHGetFileInfoW(f.ptr(text), 0, sfi, sfi.length, SHGFI_SYSICONINDEX)) return -1;
    return new DataView(sfi.buffer).getInt32(8, true);
  }

  function listIcon(kind: number, index: number): Pixels | null {
    const list = imageList(kind);
    const getIcon = getIcons.get(kind);
    if (!list || !getIcon) return null;
    const out = new BigUint64Array(1);
    if (getIcon(list, index, ILD_TRANSPARENT, new Uint8Array(out.buffer)) !== 0 || !out[0]) return null;
    const hicon = Number(out[0]);
    try {
      return iconRgba(hicon);
    } finally {
      user32.DestroyIcon(hicon);
    }
  }

  /** Side of the opaque content: a file without a 256 px frame sits small in the jumbo icon's corner. */
  function contentExtent(px: Pixels) {
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < px.height; y++)
      for (let x = 0; x < px.width; x++)
        if (px.rgba[(y * px.width + x) * 4 + 3]! > 8) {
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
    return Math.max(maxX, maxY) + 1;
  }

  /** Area-averaging downscale in premultiplied alpha (no dark fringes, no aliasing). */
  function downscale(src: Pixels, size: number): Pixels {
    const { width: sw, height: sh, rgba } = src;
    if (sw <= size && sh <= size) return src;
    const sx = sw / size;
    const sy = sh / size;
    const acc = new Float64Array(size * size * 4);
    for (let dy = 0; dy < size; dy++) {
      const y0 = dy * sy;
      const y1 = y0 + sy;
      for (let y = Math.floor(y0); y < Math.ceil(y1) && y < sh; y++) {
        const wy = Math.min(y + 1, y1) - Math.max(y, y0);
        for (let dx = 0; dx < size; dx++) {
          const x0 = dx * sx;
          const x1 = x0 + sx;
          const o = (dy * size + dx) * 4;
          for (let x = Math.floor(x0); x < Math.ceil(x1) && x < sw; x++) {
            const w = wy * (Math.min(x + 1, x1) - Math.max(x, x0));
            const i = (y * sw + x) * 4;
            const a = (rgba[i + 3]! / 255) * w;
            acc[o] = acc[o]! + rgba[i]! * a;
            acc[o + 1] = acc[o + 1]! + rgba[i + 1]! * a;
            acc[o + 2] = acc[o + 2]! + rgba[i + 2]! * a;
            acc[o + 3] = acc[o + 3]! + a;
          }
        }
      }
    }
    const area = sx * sy;
    const out = new Uint8Array(size * size * 4);
    for (let o = 0; o < out.length; o += 4) {
      const a = acc[o + 3]!;
      if (a <= 0) continue;
      out[o] = Math.round(acc[o]! / a);
      out[o + 1] = Math.round(acc[o + 1]! / a);
      out[o + 2] = Math.round(acc[o + 2]! / a);
      out[o + 3] = Math.round((a / area) * 255);
    }
    return { width: size, height: size, rgba: out };
  }

  /** The file's shell icon as RGBA at `size` physical pixels, or null when the shell has none. */
  function shellIconPixels(path: string, size: number): Pixels | null {
    try {
      const px = factoryIcon(path, size);
      if (px) return px;
    } catch (error) {
      if (!(error instanceof f.FfiUnsupported)) throw error;
    }
    // Fallback: the system image lists (SHGetFileInfo), read at the closest frame.
    const index = systemIndex(path);
    if (index < 0) return null;
    // Smallest list that still covers the size; the jumbo list only when its frame is real.
    const order = size <= 16 ? [SHIL_SMALL, SHIL_LARGE, SHIL_EXTRALARGE] : size <= 32 ? [SHIL_LARGE, SHIL_EXTRALARGE] : [SHIL_EXTRALARGE];
    if (size > 48) order.unshift(SHIL_JUMBO);
    let fallback: Pixels | null = null;
    for (const kind of size > 48 ? order : [...order, SHIL_JUMBO]) {
      const px = listIcon(kind, index);
      if (!px) continue;
      if (kind === SHIL_JUMBO && contentExtent(px) <= 64) continue;
      if (px.width >= size) return downscale(px, size);
      if (!fallback || px.width > fallback.width) fallback = px;
    }
    return fallback;
  }

  const CLSID_ShellLink = com.guid("00021401-0000-0000-C000-000000000046");
  const IID_IShellLinkW = com.guid("000214F9-0000-0000-C000-000000000046");
  const IID_IPersistFile = com.guid("0000010B-0000-0000-C000-000000000046");
  const MAX_PATH = 520;
  const drivePath = /^[a-z]:\\/i;
  const { wideText } = com;

  /** A path with its %VARIABLES% expanded, as the shell reads a shortcut's icon location; "" when too long. */
  function expanded(path: string): string {
    if (!path.includes("%")) return path;
    const out = new Uint8Array(MAX_PATH * 2);
    const length = kernel32.ExpandEnvironmentStringsW(Buffer.from(`${path}\0`, "utf16le"), out, MAX_PATH);
    return length > 0 && length <= MAX_PATH ? wideText(out) : "";
  }

  /**
   * The files the shell draws `path`'s icon from, which a copy of the icon is checked against: an
   * .exe's own; a shortcut's icon file, else its program's. Null when the icon depends on anything
   * else (a file type's handler, an app package), which no file of the path tells.
   */
  function iconSources(path: string): string[] | null {
    if (/\.exe$/i.test(path)) return [path];
    if (!/\.lnk$/i.test(path)) return null;
    com.ensureCom();
    const out = new BigUint64Array(1);
    if (com.ole32.CoCreateInstance(CLSID_ShellLink, null, 1 /* CLSCTX_INPROC_SERVER */, IID_IShellLinkW, new Uint8Array(out.buffer)) !== 0 || !out[0]) return null;
    const link = Number(out[0]);
    try {
      out[0] = 0n;
      if (com.vcall(link, 0, ["ptr", "ptr"], IID_IPersistFile, new Uint8Array(out.buffer)) !== 0 || !out[0]) return null;
      const file = Number(out[0]);
      try {
        // IPersistFile::Load(path, STGM_READ): slot 5.
        if (com.vcall(file, 5, ["ptr", "u32"], Buffer.from(`${path}\0`, "utf16le"), 0) !== 0) return null;
      } finally {
        com.release(file);
      }
      // IShellLinkW::GetIconLocation: slot 16; GetPath: slot 3.
      const icon = new Uint8Array(MAX_PATH * 2);
      com.vcall(link, 16, ["ptr", "i32", "ptr"], icon, MAX_PATH, new Uint8Array(4));
      const iconFile = wideText(icon);
      if (iconFile) {
        const source = expanded(iconFile);
        return drivePath.test(source) ? [path, source] : null;
      }
      const target = new Uint8Array(MAX_PATH * 2);
      com.vcall(link, 3, ["ptr", "i32", "ptr", "u32"], target, MAX_PATH, null, 0);
      const program = wideText(target);
      return drivePath.test(program) && /\.exe$/i.test(program) ? [path, program] : null;
    } finally {
      com.release(link);
    }
  }

  /** A picture file (.png, .ico…) as the shell renders it to fit `size` px; null when it is not there. */
  const imagePixels = (path: string, size: number) => factoryImage(path, size, SIIGBF_THUMBNAILONLY);

  return { shellIconPixels, iconSources, extractedIcon, imagePixels };
}

/**
 * What tells a window's app apart as the taskbar groups it (services/windows.ts identityOf): the
 * AppUserModelID Explorer's resolver or the window's property store gives it, the program behind
 * an ID, and the program's name.
 */
export function shellIdentity(f: ShellFfi, com: Com) {
  const { read } = f;
  const { guid, pkey, vcall, release, ensureCom, wideAt, takeWide } = com;
  const shell32 = f.dlopen("shell32.dll", {
    SHGetPropertyStoreForWindow: { args: ["ptr", "ptr", "ptr"], returns: "i32" },
    SHGetPropertyStoreFromParsingName: { args: ["ptr", "ptr", "u32", "ptr", "ptr"], returns: "i32" },
    SHCreateItemFromParsingName: { args: ["ptr", "ptr", "ptr", "ptr"], returns: "i32" },
    SHGetKnownFolderPath: { args: ["ptr", "u32", "ptr", "ptr"], returns: "i32" },
  }).symbols;
  const version = f.dlopen("version.dll", {
    GetFileVersionInfoSizeW: { args: ["ptr", "ptr"], returns: "u32" },
    GetFileVersionInfoW: { args: ["ptr", "u32", "u32", "ptr"], returns: "i32" },
    VerQueryValueW: { args: ["ptr", "ptr", "ptr", "ptr"], returns: "i32" },
  }).symbols;
  const shlwapi = f.dlopen("shlwapi.dll", {
    SHLoadIndirectString: { args: ["ptr", "ptr", "u32", "ptr"], returns: "i32" },
  }).symbols;

  const CLSID_ApplicationResolver = guid("660B90C8-73A9-4B58-8CAE-355B7F55341B");
  const IID_IApplicationResolver8 = guid("DE25675A-72DE-44B4-9373-05170450C140");
  const IID_IShellItem = guid("43826D1E-E718-42EE-BC55-A1E261C37BFE");
  const IID_IPropertyStore = guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");
  /** System.AppUserModel.ID: the app identity the taskbar groups and matches by. */
  const PKEY_AppUserModel_ID = pkey("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3", 5);
  /** System.Link.TargetParsingPath: what a shortcut points at. */
  const PKEY_Link_TargetParsingPath = pkey("B9B4B3FC-2B51-4A42-B5D8-324146AFCF25", 2);
  const VT_UI4 = 19;
  const VT_LPWSTR = 31;

  let resolver = 0;
  function appResolver(): number {
    if (resolver) return resolver;
    ensureCom();
    const out = new BigUint64Array(1);
    if (com.ole32.CoCreateInstance(CLSID_ApplicationResolver, null, 1 /* CLSCTX_INPROC_SERVER */, IID_IApplicationResolver8, new Uint8Array(out.buffer)) === 0) resolver = Number(out[0]);
    return resolver;
  }

  /** The AppUserModelID Explorer files a window's jump list under (explicit or the default one). */
  function appIdForWindow(hwnd: number): string {
    const r = appResolver();
    if (!r) return "";
    const out = new BigUint64Array(1);
    const flags = new Int32Array(3);
    // IApplicationResolver::GetAppIDForWindow: slot 5.
    const hr = vcall(r, 5, ["ptr", "ptr", "ptr", "ptr", "ptr"], hwnd, new Uint8Array(out.buffer), new Uint8Array(flags.buffer, 0, 4), new Uint8Array(flags.buffer, 4, 4), new Uint8Array(flags.buffer, 8, 4));
    return hr === 0 && out[0] ? takeWide(Number(out[0])) : "";
  }

  /** The AppUserModelID of a shortcut (a pinned .lnk), as the taskbar resolves it. */
  function appIdForShortcut(path: string): string {
    const r = appResolver();
    if (!r) return "";
    const out = new BigUint64Array(1);
    if (shell32.SHCreateItemFromParsingName(Buffer.from(`${path}\0`, "utf16le"), null, IID_IShellItem, new Uint8Array(out.buffer)) !== 0 || !out[0]) return "";
    const item = Number(out[0]);
    try {
      out[0] = 0n;
      // IApplicationResolver::GetAppIDForShortcut: slot 3.
      return vcall(r, 3, ["ptr", "ptr"], item, new Uint8Array(out.buffer)) === 0 && out[0] ? takeWide(Number(out[0])) : "";
    } finally {
      release(item);
    }
  }

  /**
   * The AppUserModelID set on the window (its property store, PKEY_AppUserModel_ID), or "" when it
   * has none. ApplicationFrameHost sets it on every Store app frame, minimized ones included, where
   * the app's CoreWindow (and so its process) is not there to ask.
   */
  function windowAppId(hwnd: number): string {
    ensureCom();
    const out = new BigUint64Array(1);
    if (shell32.SHGetPropertyStoreForWindow(hwnd, IID_IPropertyStore, new Uint8Array(out.buffer)) !== 0 || !out[0]) return "";
    const store = Number(out[0]);
    try {
      const value = new Uint8Array(24);
      // IPropertyStore::GetValue(REFPROPERTYKEY, PROPVARIANT*): slot 5.
      if (vcall(store, 5, ["ptr", "ptr"], PKEY_AppUserModel_ID, value) !== 0) return "";
      try {
        const view = new DataView(value.buffer);
        if (view.getUint16(0, true) !== VT_LPWSTR) return "";
        const text = Number(view.getBigUint64(8, true));
        return text ? wideAt(text) : "";
      } finally {
        com.ole32.PropVariantClear(value);
      }
    } finally {
      release(store);
    }
  }

  /** The path of a known folder ("{6D809377-…}" is Program Files), or "" when Windows has none. */
  function knownFolderPath(id: string): string {
    const out = new BigUint64Array(1);
    if (shell32.SHGetKnownFolderPath(guid(id), 0, null, new Uint8Array(out.buffer)) !== 0 || !out[0]) return "";
    return takeWide(Number(out[0]));
  }

  /** String (VT_LPWSTR) and unsigned (VT_UI4) properties of a shell item, null for the ones it lacks. */
  function itemValues(path: string, keys: Uint8Array[]): (string | number | null)[] {
    ensureCom();
    const out = new BigUint64Array(1);
    if (shell32.SHGetPropertyStoreFromParsingName(Buffer.from(`${path}\0`, "utf16le"), null, 0 /* GPS_DEFAULT */, IID_IPropertyStore, new Uint8Array(out.buffer)) !== 0 || !out[0]) {
      return keys.map(() => null);
    }
    const store = Number(out[0]);
    try {
      return keys.map((key) => {
        const value = new Uint8Array(24);
        // IPropertyStore::GetValue: slot 5.
        if (vcall(store, 5, ["ptr", "ptr"], key, value) !== 0) return null;
        try {
          const view = new DataView(value.buffer);
          const type = view.getUint16(0, true);
          if (type === VT_UI4) return view.getUint32(8, true);
          if (type !== VT_LPWSTR) return null;
          const text = Number(view.getBigUint64(8, true));
          return text ? wideAt(text) : "";
        } finally {
          com.ole32.PropVariantClear(value);
        }
      });
    } finally {
      release(store);
    }
  }

  /** What a shell item (a .lnk) points at, "" when it is no shortcut. */
  function linkTarget(path: string): string {
    const [target] = itemValues(path, [PKEY_Link_TargetParsingPath]);
    return typeof target === "string" ? target : "";
  }

  /**
   * The program behind an AppUserModelID as the shell resolves it: the default ID of an unnamed app
   * is its path with a known-folder prefix ("{6D809377-…}\\Google\\Chrome\\…\\chrome.exe"); a named
   * ID ("Chrome", "Microsoft.VisualStudioCode") resolves through its Start entry's link target.
   * Lower-cased; "" when the shell knows no program for it.
   */
  const programCache = new Map<string, string>();
  function programOfAppId(id: string): string {
    const cached = programCache.get(id);
    if (cached !== undefined) return cached;
    let program = "";
    const folder = /^(\{[0-9a-f-]{36}\})\\(.+)$/i.exec(id);
    if (folder) {
      const base = knownFolderPath(folder[1]!);
      if (base) program = `${base}\\${folder[2]}`;
    } else if (/^[a-z]:\\/i.test(id)) {
      program = id;
    } else {
      program = linkTarget(`shell:AppsFolder\\${id}`);
    }
    program = program.toLowerCase();
    if (programCache.size > 256) programCache.clear();
    programCache.set(id, program);
    return program;
  }

  /**
   * A program's name as Windows shows it on the taskbar (jump list title, tooltips): the
   * FileDescription in its version resource ("Google Chrome", not "chrome"); "" without one.
   */
  const descriptions = new Map<string, string>();
  function queryVersion(block: Uint8Array, path: string): { at: number; length: number } | null {
    const out = new BigUint64Array(1);
    const len = new Uint32Array(1);
    if (!version.VerQueryValueW(block, Buffer.from(`${path}\0`, "utf16le"), new Uint8Array(out.buffer), new Uint8Array(len.buffer)) || !out[0] || !len[0]) return null;
    return { at: Number(out[0]), length: len[0]! };
  }
  function fileDescription(exe: string): string {
    const key = exe.toLowerCase();
    const hit = descriptions.get(key);
    if (hit !== undefined) return hit;
    let name = "";
    try {
      const path = Buffer.from(`${exe}\0`, "utf16le");
      const size = version.GetFileVersionInfoSizeW(path, null);
      if (size) {
        const block = new Uint8Array(size);
        if (version.GetFileVersionInfoW(path, 0, size, block)) {
          // The first language/code page the file declares, then the usual US English/Unicode one.
          const languages: string[] = [];
          const translation = queryVersion(block, "\\VarFileInfo\\Translation");
          if (translation && translation.length >= 4) {
            const lang = read.u16(translation.at, 0);
            const page = read.u16(translation.at, 2);
            languages.push(lang.toString(16).padStart(4, "0") + page.toString(16).padStart(4, "0"));
          }
          languages.push("040904b0", "040904e4");
          for (const language of languages) {
            const value = queryVersion(block, `\\StringFileInfo\\${language}\\FileDescription`);
            if (!value) continue;
            // VerQueryValueW returns the length in characters, terminator included.
            name = Buffer.from(f.toArrayBuffer(value.at, 0, value.length * 2)).toString("utf16le").replace(/\0.*$/s, "").trim();
            if (name) break;
          }
        }
      }
    } catch {
      name = "";
    }
    if (descriptions.size > 512) descriptions.clear();
    descriptions.set(key, name);
    return name;
  }

  /** "@shell32.dll,-1234" / "@{Package?ms-resource://…}" resolved as the shell shows it. */
  function indirect(text: string): string {
    if (!text.startsWith("@")) return text;
    const out = new Uint8Array(1024);
    return shlwapi.SHLoadIndirectString(Buffer.from(`${text}\0`, "utf16le"), out, 512, null) === 0 ? com.wideText(out) : text;
  }

  return { appIdForWindow, appIdForShortcut, windowAppId, knownFolderPath, itemValues, programOfAppId, fileDescription, indirect };
}

/** Known folders the shell writes as their GUID at the head of a program's default AppUserModelID. */
const DEFAULT_ID_FOLDERS: [string, string][] = [
  ["{6D809377-6AF0-444B-8957-A3773F02200E}", process.env.ProgramW6432 ?? process.env.ProgramFiles ?? ""],
  ["{7C5A40EF-A0FB-4BFC-874A-C0F2E0B9FA8E}", process.env["ProgramFiles(x86)"] ?? ""],
  ["{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}", process.env.SystemRoot ? `${process.env.SystemRoot}\\System32` : ""],
  ["{D65231B0-B2F1-4857-A4CE-A8E7C6EA7D27}", process.env.SystemRoot ? `${process.env.SystemRoot}\\SysWOW64` : ""],
  ["{F38BF404-1D43-42F2-9305-67DE0B28FC23}", process.env.SystemRoot ?? ""],
];

/**
 * The default AppUserModelID of a program that is not running and has no shortcut to ask the
 * resolver about: its path, with the known-folder prefix written as the folder's GUID.
 */
export function defaultAppIdForProgram(path: string): string {
  const lower = path.toLowerCase();
  for (const [id, dir] of DEFAULT_ID_FOLDERS) {
    if (dir && lower.startsWith(`${dir.toLowerCase()}\\`)) return `${id}${path.slice(dir.length)}`;
  }
  return path;
}

/** Whose jump list: a window, with its app's pin or program for when the window names no app; or an AppUserModelID already known. */
export type JumpTarget = { hwnd: number; path: string } | { appId: string };

/** One entry of a jump list, as plain data: what crosses from the thread that read it. */
export interface JumpRow {
  label: string;
  /** What the shell draws its icon from: a file path, the link's icon file, the picture a packaged app gave it, or its target. */
  iconPath: string;
  /** The link's own icon resource (IShellLink::GetIconLocation), drawn instead when set. */
  iconIndex: number | null;
  /** That resource or picture at the size the list was asked at; null without one, or when it cannot be read. */
  icon: Pixels | null;
  /** In the list's "Fixado" category. */
  pinned: boolean;
  /** Only items the automatic list can hold are pinnable (files, folders, links). */
  pinnable: boolean;
  /** Parsing name, or link target and arguments: what tells the item apart in a list read again. */
  id: string;
  /** The item's place among the list's objects, which jumpOpen and jumpPin name it by. */
  row: number;
}

export interface JumpSection {
  kind: "pinned" | "recent" | "frequent" | "custom" | "tasks";
  /** The app's own name for a custom category; "" for the shell's own categories. */
  title: string;
  items: JumpRow[];
}

export interface JumpListData {
  appId: string;
  categories: JumpSection[];
}

/**
 * An app's jump list, read from the same shell objects Explorer's taskbar builds it from:
 *  - the AppUserModelID through IApplicationResolver (what Explorer asks for a window or a pinned
 *    shortcut), so default IDs ("{6D809377-…}\\App\\app.exe") match the ones Windows stores under;
 *  - pinned / recent / frequent items from IAutomaticDestinationList (the AutomaticDestinations
 *    store; IApplicationDocumentLists is its read-only, documented face);
 *  - the app's own categories and tasks from IInternalCustomDestinationList (the CustomDestinations
 *    store that ICustomDestinationList writes).
 * The automatic and internal custom lists are the shell's undocumented interfaces (the IIDs Windows
 * 10/11 answer to); items are opened through their shell context menu's default verb (a packaged
 * app's by activating the app with their arguments) and pinned or unpinned with
 * IAutomaticDestinationList::PinItem, as the jump list's pin button does.
 *
 * Each list's objects belong to the apartment of the thread that read it, so they stay here, under
 * the number the dock gave the list, until the dock releases it; the dock gets plain data.
 */
export function jumpLists(f: ShellFfi, com: Com, identity: ReturnType<typeof shellIdentity>, icons: ReturnType<typeof shellIcons>) {
  const { guid, pkey, vcall, release, ensureCom, wideText, wideAt, takeWide } = com;
  const user32 = f.dlopen("user32.dll", {
    CreatePopupMenu: { args: [], returns: "ptr" },
    DestroyMenu: { args: ["ptr"], returns: "i32" },
    GetMenuDefaultItem: { args: ["ptr", "u32", "u32"], returns: "u32" },
  }).symbols;
  const advapi32 = f.dlopen("advapi32.dll", {
    RegGetValueW: { args: ["u64", "ptr", "ptr", "u32", "ptr", "ptr", "ptr"], returns: "i32" },
  }).symbols;
  const kernel32 = f.dlopen("kernel32.dll", {
    GetPackagesByPackageFamily: { args: ["ptr", "ptr", "ptr", "ptr", "ptr"], returns: "i32" },
    GetPackagePathByFullName: { args: ["ptr", "ptr", "ptr"], returns: "i32" },
  }).symbols;

  const CLSID_AutomaticDestinationList = guid("F0AE1542-F497-484B-A175-A20DB09144BA");
  const IID_IAutomaticDestinationList = guid("E9C5EF8D-FD41-4F72-BA87-EB03BAD5817C");
  const CLSID_DestinationList = guid("77F10CF0-3DB5-4966-B520-B7C54FD35ED6");
  const IID_IInternalCustomDestinationList = guid("507101CD-F6AD-46C8-8E20-EEB9E6BAC47F");
  const IID_IObjectArray = guid("92CA9DCD-5622-4BBA-A805-5E9F541BD8C9");
  const IID_IUnknown = guid("00000000-0000-0000-C000-000000000046");
  const IID_IShellItem = guid("43826D1E-E718-42EE-BC55-A1E261C37BFE");
  const IID_IShellLinkW = guid("000214F9-0000-0000-C000-000000000046");
  const IID_IPropertyStore = guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");
  const IID_IContextMenu = guid("000214E4-0000-0000-C000-000000000046");
  const BHID_SFUIObject = guid("3981E225-F559-11D3-8E3A-00C04F6837D5");
  const PKEY_Title = pkey("F29F85E0-4FF9-1068-AB91-08002B27B3D9", 2);
  const PKEY_AppUserModel_IsDestListSeparator = pkey("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3", 6);
  const PKEY_AppUserModel_ID = pkey("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3", 5);
  const PKEY_AppUserModel_ActivationContext = pkey("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3", 20);
  const PKEY_AppUserModel_DestListLogoUri = pkey("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3", 29);
  const CLSID_ApplicationActivationManager = guid("45BA127D-10A8-46EA-8AB7-56EA9078943C");
  const IID_IApplicationActivationManager = guid("2E941141-7F97-4756-BA1D-9DECDE894A3D");
  const HKCU = 0xffffffff80000001n;
  const TRACK_DOCS = "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced";

  function create(clsid: Uint8Array, iid: Uint8Array): number {
    ensureCom();
    const out = new BigUint64Array(1);
    if (com.ole32.CoCreateInstance(clsid, null, 1 /* CLSCTX_INPROC_SERVER */, iid, new Uint8Array(out.buffer)) !== 0) return 0;
    return Number(out[0]);
  }
  function query(obj: number, iid: Uint8Array): number {
    const out = new BigUint64Array(1);
    return vcall(obj, 0, ["ptr", "ptr"], iid, new Uint8Array(out.buffer)) === 0 ? Number(out[0]) : 0;
  }
  /** A DWORD of Explorer's settings under HKEY_CURRENT_USER, null when it is missing. */
  function userDword(name: string): number | null {
    const data = new Uint32Array(1);
    const size = new Uint32Array([4]);
    // RRF_RT_REG_DWORD.
    const found = advapi32.RegGetValueW(HKCU, Buffer.from(`${TRACK_DOCS}\0`, "utf16le"), Buffer.from(`${name}\0`, "utf16le"), 0x10, null, new Uint8Array(data.buffer), new Uint8Array(size.buffer)) === 0;
    return found ? data[0]! : null;
  }

  /** The AppUserModelID Explorer files the list under: asked of the window, else of the pin or program. */
  function appIdOf(target: JumpTarget): string {
    if ("appId" in target) return target.appId;
    const fromWindow = target.hwnd ? identity.appIdForWindow(target.hwnd) : "";
    if (fromWindow) return fromWindow;
    const { path } = target;
    const packaged = /^shell:AppsFolder\\(.+)$/i.exec(path);
    if (packaged) return packaged[1]!;
    if (/\.lnk$/i.test(path)) return identity.appIdForShortcut(path);
    return /^[a-z]:\\/i.test(path) ? defaultAppIdForProgram(path) : "";
  }

  interface Destination {
    obj: number;
    label: string;
    iconPath: string;
    iconIndex: number | null;
    /** The file of the picture a packaged app gave the item (DestListLogoUri), "" without one. */
    logo: string;
    /** Identity for de-duplication against the pinned list: parsing name or link target + args. */
    id: string;
    separator: boolean;
    /** A packaged app's item: its link points at no program; the app starts with these arguments. */
    activate: { appId: string; args: string } | null;
  }

  /** A string property: VT_LPWSTR, or VT_BSTR as packaged apps' jump lists write theirs; null without one. */
  function textValue(store: number, key: Uint8Array): string | null {
    const value = new Uint8Array(24);
    const view = new DataView(value.buffer);
    try {
      // IPropertyStore::GetValue: slot 5.
      if (vcall(store, 5, ["ptr", "ptr"], key, value) !== 0) return null;
      const type = view.getUint16(0, true);
      if (type !== 31 /* VT_LPWSTR */ && type !== 8 /* VT_BSTR */) return null;
      const text = Number(view.getBigUint64(8, true));
      return text ? wideAt(text) : "";
    } finally {
      com.ole32.PropVariantClear(value);
    }
  }

  /** A package family's installed package, its full name and folder; null when none is. Kept for one list. */
  const packages = new Map<string, { fullName: string; path: string } | null>();
  function packageOf(family: string) {
    if (packages.has(family)) return packages.get(family)!;
    let found: { fullName: string; path: string } | null = null;
    const name = Buffer.from(`${family}\0`, "utf16le");
    const count = new Uint32Array(1);
    const length = new Uint32Array(1);
    // ERROR_INSUFFICIENT_BUFFER (122) gives the sizes to read them with.
    if (kernel32.GetPackagesByPackageFamily(name, new Uint8Array(count.buffer), null, new Uint8Array(length.buffer), null) === 122 && count[0] && length[0]) {
      const names = new BigUint64Array(count[0]);
      const buffer = new Uint8Array(length[0] * 2);
      if (kernel32.GetPackagesByPackageFamily(name, new Uint8Array(count.buffer), new Uint8Array(names.buffer), new Uint8Array(length.buffer), buffer) === 0 && count[0]) {
        const fullName = wideAt(Number(names[0]));
        const full = Buffer.from(`${fullName}\0`, "utf16le");
        const size = new Uint32Array(1);
        if (kernel32.GetPackagePathByFullName(full, new Uint8Array(size.buffer), null) === 122 && size[0]) {
          const path = new Uint8Array(size[0] * 2);
          if (kernel32.GetPackagePathByFullName(full, new Uint8Array(size.buffer), path) === 0) found = { fullName, path: wideText(path) };
        }
      }
    }
    packages.set(family, found);
    return found;
  }

  /**
   * An indirect string as the shell shows it. A packaged app's names the package version that wrote
   * it ("@{App_1.2.0.0_x64__id?ms-resource:…}"), gone once the app is updated: then the one installed.
   */
  function shown(text: string): string {
    const resolved = identity.indirect(text);
    const ref = resolved === text ? /^@\{([^_?]+)_[^_?]*_[^_?]*_[^_?]*_([^_?]+)\?(.*)\}$/.exec(text) : null;
    const current = ref ? packageOf(`${ref[1]}_${ref[2]}`)?.fullName : undefined;
    return current ? identity.indirect(`@{${current}?${ref![3]}}`) : resolved;
  }

  /**
   * The file of a packaged app's picture as its package resolves the URI: ms-appx:/// through the
   * package's resources (the variant for this PC's scale and contrast), else in its folder;
   * ms-appdata:///local|roaming|temp/ in its app data; a drive path as it is. "" for anything else.
   */
  function logoFile(uri: string, family: string): string {
    if (/^[a-z]:\\/i.test(uri)) return uri;
    const ref = /^ms-app(x|data):\/\/([^/]*)(\/[^?#]*)/i.exec(uri);
    const pkg = ref && family ? packageOf(family) : null;
    if (!ref || !pkg) return "";
    let path: string;
    try {
      path = decodeURIComponent(ref[3]!);
    } catch {
      return "";
    }
    if (ref[1]!.toLowerCase() === "x") {
      const file = identity.indirect(`@{${pkg.fullName}?ms-resource://${ref[2]}/Files${path}}`);
      return file.startsWith("@") ? pkg.path + path.replace(/\//g, "\\") : file;
    }
    const state = /^\/(local|roaming|temp)(\/.+)$/i.exec(path);
    const root = process.env.LOCALAPPDATA;
    if (!state || !root) return "";
    const folder = state[1]!.toLowerCase();
    return `${root}\\Packages\\${family}\\${folder[0]!.toUpperCase()}${folder.slice(1)}State${state[2]!.replace(/\//g, "\\")}`;
  }

  function describe(obj: number, appId: string): Destination | null {
    const item = query(obj, IID_IShellItem);
    if (item) {
      try {
        const out = new BigUint64Array(1);
        // IShellItem::GetDisplayName: slot 5. SIGDN_NORMALDISPLAY, SIGDN_DESKTOPABSOLUTEPARSING.
        const label = vcall(item, 5, ["u32", "ptr"], 0, new Uint8Array(out.buffer)) === 0 && out[0] ? takeWide(Number(out[0])) : "";
        out[0] = 0n;
        const parsing = vcall(item, 5, ["u32", "ptr"], 0x80028000, new Uint8Array(out.buffer)) === 0 && out[0] ? takeWide(Number(out[0])) : "";
        return { obj, label, iconPath: parsing, iconIndex: null, logo: "", id: parsing.toLowerCase(), separator: false, activate: null };
      } finally {
        release(item);
      }
    }
    const link = query(obj, IID_IShellLinkW);
    if (!link) return null;
    try {
      let title = "";
      let separator = false;
      let app = "";
      let context: string | null = null;
      let logo = "";
      const store = query(link, IID_IPropertyStore);
      if (store) {
        title = textValue(store, PKEY_Title) ?? "";
        const value = new Uint8Array(24);
        const view = new DataView(value.buffer);
        // IPropertyStore::GetValue: slot 5.
        if (vcall(store, 5, ["ptr", "ptr"], PKEY_AppUserModel_IsDestListSeparator, value) === 0 && view.getUint16(0, true) === 11 /* VT_BOOL */) {
          separator = view.getInt16(8, true) !== 0;
        }
        com.ole32.PropVariantClear(value);
        app = textValue(store, PKEY_AppUserModel_ID) ?? "";
        context = textValue(store, PKEY_AppUserModel_ActivationContext);
        logo = textValue(store, PKEY_AppUserModel_DestListLogoUri) ?? "";
        release(store);
      }
      // IShellLinkW: GetPath slot 3, GetArguments slot 10, GetIconLocation slot 16.
      const target = new Uint8Array(1040);
      vcall(link, 3, ["ptr", "i32", "ptr", "u32"], target, 520, null, 0);
      const args = new Uint8Array(4096);
      vcall(link, 10, ["ptr", "i32"], args, 2048);
      const icon = new Uint8Array(1040);
      const index = new Int32Array(1);
      vcall(link, 16, ["ptr", "i32", "ptr"], icon, 520, new Uint8Array(index.buffer));
      const path = wideText(target);
      const iconFile = wideText(icon);
      // A packaged app's item (Windows.UI.StartScreen.JumpList) links to a placeholder named after
      // the app, which opens nothing: the app is activated by its ID with the item's arguments.
      const activate = app && context !== null ? { appId: app, args: context } : null;
      return {
        obj,
        label: shown(title) || path.replace(/^.*\\/, ""),
        iconPath: iconFile || (activate ? `shell:AppsFolder\\${app}` : path),
        iconIndex: iconFile ? index[0]! : null,
        logo: logo && !iconFile ? logoFile(logo, /^([^!]+)!/.exec(app || appId)?.[1] ?? "") : "",
        id: `${path}|${wideText(args)}${activate ? `|${activate.args}` : ""}`.toLowerCase(),
        separator,
        activate,
      };
    } finally {
      release(link);
    }
  }

  /** The array's named entries; the objects kept go into `held`, the rest are released with the array. */
  function destinations(array: number, held: number[], appId: string): Destination[] {
    const list: Destination[] = [];
    try {
      const count = new Uint32Array(1);
      // IObjectArray: GetCount slot 3, GetAt slot 4.
      vcall(array, 3, ["ptr"], new Uint8Array(count.buffer));
      for (let i = 0; i < count[0]!; i++) {
        const out = new BigUint64Array(1);
        if (vcall(array, 4, ["u32", "ptr", "ptr"], i, IID_IUnknown, new Uint8Array(out.buffer)) !== 0 || !out[0]) continue;
        const obj = Number(out[0]);
        const d = describe(obj, appId);
        if (d && !d.separator && d.label) {
          held.push(obj);
          list.push(d);
        } else {
          release(obj);
        }
      }
    } finally {
      release(array);
    }
    return list;
  }

  /** Opens a destination as the jump list does: its shell context menu's default verb. */
  function invokeDefault(obj: number) {
    let menu = 0;
    const item = query(obj, IID_IShellItem);
    if (item) {
      const out = new BigUint64Array(1);
      // IShellItem::BindToHandler: slot 3.
      if (vcall(item, 3, ["ptr", "ptr", "ptr", "ptr"], null, BHID_SFUIObject, IID_IContextMenu, new Uint8Array(out.buffer)) === 0) menu = Number(out[0]);
      release(item);
    } else {
      menu = query(obj, IID_IContextMenu);
    }
    if (!menu) return;
    const hmenu = user32.CreatePopupMenu() as Pointer;
    try {
      // IContextMenu::QueryContextMenu (slot 3), CMF_DEFAULTONLY: just the verb a double-click runs.
      if (vcall(menu, 3, ["ptr", "u32", "u32", "u32", "u32"], hmenu, 0, 1, 0x7fff, 1) < 0) return;
      const id = user32.GetMenuDefaultItem(hmenu, 0, 0) as number;
      const openVerb = new TextEncoder().encode("open\0");
      // CMINVOKECOMMANDINFO (56 bytes on x64): cbSize, fMask, hwnd, lpVerb at 16, nShow at 40.
      const info = new Uint8Array(56);
      const view = new DataView(info.buffer);
      view.setUint32(0, 56, true);
      // lpVerb: the default item's offset (MAKEINTRESOURCE), else the "open" verb by name.
      view.setBigUint64(16, id !== 0xffffffff && id >= 1 ? BigInt(id - 1) : BigInt(f.ptr(openVerb)), true);
      view.setInt32(40, 1 /* SW_SHOWNORMAL */, true);
      // IContextMenu::InvokeCommand: slot 4.
      vcall(menu, 4, ["ptr"], info);
    } finally {
      user32.DestroyMenu(hmenu);
      release(menu);
    }
  }

  /** Starts a packaged app with an item's arguments, as its launch contract gets them. */
  function activateApp(app: { appId: string; args: string }) {
    const manager = create(CLSID_ApplicationActivationManager, IID_IApplicationActivationManager);
    if (!manager) return;
    try {
      // IApplicationActivationManager::ActivateApplication(appUserModelId, arguments, AO_NONE, processId): slot 3.
      vcall(manager, 3, ["ptr", "ptr", "u32", "ptr"], Buffer.from(`${app.appId}\0`, "utf16le"), Buffer.from(`${app.args}\0`, "utf16le"), 0, new Uint8Array(4));
    } finally {
      release(manager);
    }
  }

  /** Link icons by file, index and size (a picture file without an index), read once as the dock did for each. */
  const linkIcons = new Map<string, Pixels | null>();
  function linkIcon(path: string, index: number | null, px: number): Pixels | null {
    const key = `${path.toLowerCase()},${index}|${px}`;
    let icon = linkIcons.get(key);
    if (icon === undefined) {
      icon = index === null ? icons.imagePixels(path, px) : icons.extractedIcon(path, index, px);
      if (linkIcons.size > 256) linkIcons.clear();
      linkIcons.set(key, icon);
    }
    return icon;
  }

  /** The lists handed out, by the dock's number: every object kept, the automatic list, and each row's item. */
  const lists = new Map<number, { objects: number[]; auto: number; autoReady: boolean; rows: Destination[] }>();

  /**
   * The jump list Explorer would show for an app: "Fixado" first, then the app's categories in its
   * order (custom ones, the known Recent/Frequent one, "Tarefas"); apps without a custom list get
   * the default Recent category. Recent/frequent items obey "Mostrar itens abertos recentemente…"
   * (Start_TrackDocs) and the "JumpListItems_Maximum" count, and skip what is already pinned.
   * Link icons are read at `px` (none at 0). Kept as list `list` until releaseJumpList.
   */
  function readJumpList(list: number, target: JumpTarget, px: number): JumpListData {
    const appId = appIdOf(target);
    if (!appId) return { appId, categories: [] };
    const held = { objects: [] as number[], auto: 0, autoReady: false, rows: [] as Destination[] };
    lists.set(list, held);
    packages.clear();
    try {
      return { appId, categories: categoriesOf(appId, held, px) };
    } catch (error) {
      releaseJumpList(list);
      throw error;
    }
  }

  function categoriesOf(appId: string, held: { objects: number[]; auto: number; autoReady: boolean; rows: Destination[] }, px: number): JumpSection[] {
    const id = Buffer.from(`${appId}\0`, "utf16le");
    const auto = create(CLSID_AutomaticDestinationList, IID_IAutomaticDestinationList);
    const custom = create(CLSID_DestinationList, IID_IInternalCustomDestinationList);
    if (auto) held.objects.push(auto);
    if (custom) held.objects.push(custom);
    // IAutomaticDestinationList::Initialize: slot 3.
    const autoReady = !!auto && vcall(auto, 3, ["ptr", "ptr", "ptr"], id, null, null) === 0;
    held.auto = auto;
    held.autoReady = autoReady;
    const trackDocs = userDword("Start_TrackDocs") !== 0;
    const max = Number(userDword("JumpListItems_Maximum") ?? 10) || 10;

    // IAutomaticDestinationList::GetList (slot 5): 0 pinned, 1 recent, 2 frequent; flag 1 drops unnamed.
    const autoList = (type: number, count: number) => {
      if (!autoReady) return [];
      const out = new BigUint64Array(1);
      if (vcall(auto, 5, ["i32", "i32", "i32", "ptr", "ptr"], type, count, 1, IID_IObjectArray, new Uint8Array(out.buffer)) !== 0 || !out[0]) return [];
      return destinations(Number(out[0]), held.objects, appId);
    };
    const pinnedList = autoList(0, 100);
    const pinnedIds = new Set(pinnedList.map((d) => d.id));

    const toRow = (d: Destination, pinnable: boolean): JumpRow => {
      held.rows.push(d);
      const logo = px && d.logo ? linkIcon(d.logo, null, px) : null;
      return {
        label: d.label,
        iconPath: logo ? d.logo : d.iconPath,
        iconIndex: d.iconIndex,
        icon: logo ?? (px && d.iconPath && d.iconIndex !== null ? linkIcon(d.iconPath, d.iconIndex, px) : null),
        pinned: pinnedIds.has(d.id),
        pinnable: pinnable && autoReady,
        id: d.id,
        row: held.rows.length - 1,
      };
    };
    const unpinned = (list: Destination[]) => list.filter((d) => !pinnedIds.has(d.id)).slice(0, max);

    const categories: JumpSection[] = [];
    if (pinnedList.length) categories.push({ kind: "pinned", title: "", items: pinnedList.map((d) => toRow(d, true)) });

    let customCount = 0;
    const count = new Uint32Array(1);
    // IInternalCustomDestinationList: SetApplicationID slot 4, GetCategoryCount slot 6.
    if (custom && vcall(custom, 4, ["ptr"], id) === 0 && vcall(custom, 6, ["ptr"], new Uint8Array(count.buffer)) === 0) customCount = count[0]!;
    for (let i = 0; i < customCount; i++) {
      // APPDESTCATEGORY: type at 0 (0 custom, 1 known, 2 tasks), name / known subtype at 8.
      const cat = new Uint8Array(64);
      const view = new DataView(cat.buffer);
      // GetCategory (slot 7) with GETCATFLAG_DEFAULT.
      if (vcall(custom, 7, ["u32", "u32", "ptr"], i, 1, cat) !== 0) continue;
      const type = view.getInt32(0, true);
      if (type === 1) {
        if (!trackDocs) continue;
        const frequent = view.getInt32(8, true) === 1; // KDC_FREQUENT = 1, KDC_RECENT = 2
        const items = unpinned(autoList(frequent ? 2 : 1, max + pinnedList.length));
        if (items.length) categories.push({ kind: frequent ? "frequent" : "recent", title: "", items: items.map((d) => toRow(d, true)) });
        continue;
      }
      let title = "";
      if (type === 0) {
        const name = Number(view.getBigUint64(8, true));
        if (name) title = shown(takeWide(name));
      }
      const out = new BigUint64Array(1);
      // EnumerateCategoryDestinations: slot 9.
      if (vcall(custom, 9, ["u32", "ptr", "ptr"], i, IID_IObjectArray, new Uint8Array(out.buffer)) !== 0 || !out[0]) continue;
      const list = destinations(Number(out[0]), held.objects, appId);
      const items = type === 2 ? list : list.filter((d) => !pinnedIds.has(d.id));
      if (items.length) categories.push({ kind: type === 2 ? "tasks" : "custom", title, items: items.map((d) => toRow(d, type !== 2)) });
    }
    // No custom list: the shell's default jump list is the Recent category.
    if (!customCount && trackDocs) {
      const items = unpinned(autoList(1, max + pinnedList.length));
      if (items.length) categories.push({ kind: "recent", title: "", items: items.map((d) => toRow(d, true)) });
    }
    // The taskbar draws "Tarefas" last whatever the order the app committed its list in.
    return [...categories.filter((c) => c.kind !== "tasks"), ...categories.filter((c) => c.kind === "tasks")];
  }

  /** Opens an item of a list kept here; false when this thread holds no such list. */
  function openJumpItem(list: number, row: number): boolean {
    const item = lists.get(list)?.rows[row];
    if (!item) return false;
    if (item.activate) activateApp(item.activate);
    else invokeDefault(item.obj);
    return true;
  }

  /** Pins (`pin`) or unpins an item of a list kept here; false when this thread holds no such list. */
  function pinJumpItem(list: number, row: number, pin: boolean): boolean {
    const held = lists.get(list);
    const item = held?.rows[row];
    if (!held || !item) return false;
    // IAutomaticDestinationList::PinItem (slot 7): -1 appends to the pinned list, -2 unpins.
    if (held.autoReady) vcall(held.auto, 7, ["ptr", "i32"], item.obj, pin ? -1 : -2);
    return true;
  }

  function releaseJumpList(list: number) {
    const held = lists.get(list);
    if (!held) return;
    lists.delete(list);
    for (const obj of held.objects) release(obj);
  }

  return { readJumpList, openJumpItem, pinJumpItem, releaseJumpList };
}

/** Every lookup, made for one thread. */
export function shellLookups(f: ShellFfi, com: Com) {
  const icons = shellIcons(f, com);
  const identity = shellIdentity(f, com);
  return { ...icons, ...identity, ...jumpLists(f, com, identity, icons) };
}

export type ShellLookups = ReturnType<typeof shellLookups>;

export type Job =
  | { op: "icon"; path: string; px: number }
  /** The window's AppUserModelID: Explorer's resolver first when `resolver`, then its property store. */
  | { op: "windowId"; hwnd: number; resolver: boolean }
  | { op: "program"; id: string }
  | { op: "description"; exe: string }
  /** Reads a jump list and keeps it as list `list` (jumpLists' readJumpList). */
  | { op: "jumpList"; list: number; target: JumpTarget; px: number }
  /** These answer false when the thread holds no list `list`. */
  | { op: "jumpOpen"; list: number; row: number }
  | { op: "jumpPin"; list: number; row: number; pin: boolean }
  | { op: "jumpRelease"; list: number };

/** A job as posted to the worker, numbered for its reply. */
export type Request = { seq: number; job: Job };
export type Reply = { seq: number; value?: unknown; error?: string };

/** One job's answer, on whichever thread runs it. */
export function answer(lookups: ShellLookups, job: Job): unknown {
  switch (job.op) {
    case "icon":
      return lookups.shellIconPixels(job.path, job.px);
    case "windowId":
      return (job.resolver && lookups.appIdForWindow(job.hwnd)) || lookups.windowAppId(job.hwnd);
    case "program":
      return lookups.programOfAppId(job.id);
    case "description":
      return lookups.fileDescription(job.exe);
    case "jumpList":
      return lookups.readJumpList(job.list, job.target, job.px);
    case "jumpOpen":
      return lookups.openJumpItem(job.list, job.row);
    case "jumpPin":
      return lookups.pinJumpItem(job.list, job.row, job.pin);
    case "jumpRelease":
      return lookups.releaseJumpList(job.list);
  }
}

type Fs = Pick<typeof import("node:fs"), "readFileSync" | "writeFileSync" | "renameSync" | "statSync" | "mkdirSync" | "readdirSync" | "unlinkSync">;

/**
 * The worker's loop. Lookups for windows and names, and jump lists, go before icons, so a new
 * window is grouped and a right-click's menu opens while a start-up's icons are still being read. Icons of programs and their shortcuts are kept in
 * `cacheDir`, checked against the date and size of the files they come from (shellIcons'
 * iconSources); other icons (documents, folders, shell: entries) are read each run. Once the queue
 * is empty the cache's files are checked one at a time, and the ones whose files changed or are
 * gone are deleted. Answers ready within a frame of each other are posted together, so the dock
 * renders them once.
 */
export function serve(lookups: ShellLookups, fs: Fs, cacheDir: string) {
  const urgent: Request[] = [];
  const icons: Request[] = [];
  let replies: Reply[] = [];
  let transfer: ArrayBuffer[] = [];
  let since = 0;
  let queued = false;
  let madeDir = false;

  /** FNV-1a of the text: a file name per path and size (the file's header names both, so a clash only misses). */
  const fileName = (text: string) => {
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
    return hash.toString(36);
  };
  const stamp = (path: string): [string, number, number] | null => {
    try {
      const stat = fs.statSync(path);
      return [path, stat.mtimeMs, stat.size];
    } catch {
      return null;
    }
  };
  /** Written into each file: one written under other rules is not read. */
  const FORMAT = 3;
  /** A temporary file no older than this may be a write under way. */
  const TEMP_MS = 60_000;
  /** A cache file's header and pixels, while the files its icon came from are as they were. */
  function current(file: string): { head: { path: string; px: number; width: number; height: number }; rgba: Uint8Array } | null {
    let data: Uint8Array;
    try {
      data = fs.readFileSync(file);
    } catch {
      return null;
    }
    const end = data.indexOf(10);
    if (end < 0) return null;
    try {
      const head = JSON.parse(new TextDecoder().decode(data.subarray(0, end)));
      if (head.format !== FORMAT || !Array.isArray(head.files)) return null;
      for (const [source, modified, size] of head.files) {
        const now = stamp(source);
        if (!now || now[1] !== modified || now[2] !== size) return null;
      }
      const rgba = data.subarray(end + 1);
      return rgba.length === head.width * head.height * 4 ? { head, rgba } : null;
    } catch {
      return null;
    }
  }
  function stored(file: string, path: string, px: number): Pixels | null {
    const entry = current(file);
    if (!entry || entry.head.path !== path.toLowerCase() || entry.head.px !== px) return null;
    // A copy with a buffer of its own: the reply hands the buffer over to the dock's thread.
    return { width: entry.head.width, height: entry.head.height, rgba: new Uint8Array(entry.rgba) };
  }
  function keep(file: string, path: string, px: number, pixels: Pixels) {
    const files = lookups.iconSources(path)?.map(stamp);
    if (!files || files.some((s) => !s)) return;
    try {
      if (!madeDir) fs.mkdirSync(cacheDir, { recursive: true });
      madeDir = true;
      const head = new TextEncoder().encode(`${JSON.stringify({ format: FORMAT, path: path.toLowerCase(), px, files, width: pixels.width, height: pixels.height })}\n`);
      const data = new Uint8Array(head.length + pixels.rgba.length);
      data.set(head);
      data.set(pixels.rgba, head.length);
      // Each bar's process (runtime/bar.ts) its own: two writing the same icon each replace it whole.
      const temp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(temp, data);
      fs.renameSync(temp, file);
    } catch (error) {
      console.error("[shell-worker] icon cache", error);
    }
  }
  const cached: ShellLookups = {
    ...lookups,
    shellIconPixels(path, px) {
      const file = /^[a-z]:\\/i.test(path) ? `${cacheDir}\\${fileName(`${path.toLowerCase()}|${px}`)}.rgba` : "";
      const hit = file ? stored(file, path, px) : null;
      if (hit) return hit;
      // Not stored: what is ready goes out before the read, which can take 100 ms.
      flush();
      const pixels = lookups.shellIconPixels(path, px);
      if (pixels && file) keep(file, path, px, pixels);
      return pixels;
    },
  };

  /** The cache's files not checked yet this run (null until the first check). */
  let unchecked: string[] | null = null;
  /** Checks one cache file, deleting it unless current; false once all are checked. */
  function sweep(): boolean {
    if (!unchecked) {
      try {
        unchecked = fs.readdirSync(cacheDir);
      } catch {
        unchecked = [];
      }
    }
    const name = unchecked.pop();
    if (name === undefined) return false;
    const file = `${cacheDir}\\${name}`;
    // Another bar's write under way; one older was left by a process that ended in the middle of it.
    if (name.endsWith(".tmp") && Date.now() - (stamp(file)?.[1] ?? 0) < TEMP_MS) return true;
    if (!name.endsWith(".rgba") || !current(file)) {
      try {
        fs.unlinkSync(file);
      } catch {
        // Gone already, or not a file.
      }
    }
    return true;
  }

  function flush() {
    if (!replies.length) return;
    postMessage(replies, transfer);
    replies = [];
    transfer = [];
  }
  function schedule() {
    if (queued) return;
    queued = true;
    setImmediate(next);
  }
  function next() {
    queued = false;
    const request = urgent.shift() ?? icons.shift();
    // Idle: one cache file per turn, so a request that comes meanwhile waits for one at most.
    if (!request) {
      if (sweep()) schedule();
      return;
    }
    if (!replies.length) since = performance.now();
    try {
      const value = answer(cached, request.job);
      replies.push({ seq: request.seq, value });
      if (request.job.op === "icon" && value) transfer.push((value as Pixels).rgba.buffer as ArrayBuffer);
    } catch (error) {
      replies.push({ seq: request.seq, error: String(error) });
    }
    const more = urgent.length + icons.length > 0;
    if (!more || request.job.op !== "icon" || performance.now() - since >= 16) flush();
    if (more || !unchecked || unchecked.length) schedule();
  }
  (globalThis as unknown as { onmessage: (event: MessageEvent<Request>) => void }).onmessage = (event) => {
    (event.data.job.op === "icon" ? icons : urgent).push(event.data);
    schedule();
  };
}
