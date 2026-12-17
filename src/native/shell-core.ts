import type * as ffi from "./ffi";
import type { Pointer } from "./ffi";
import type * as wide from "./wide";

/**
 * Shell icons and the lookups behind a window's app identity (its AppUserModelID, the program
 * behind an ID, the program's name), and the loop of the worker that reads them off the dock's
 * thread (services/shell-worker.ts). The worker loads this file's source text, so it imports
 * nothing but types: the native calls come in as a ShellFfi (shell-here.ts makes the dock's own).
 */

/** The native calls the factories make: ./ffi and ./wide on the dock's thread; bun:ffi and ./wide in the worker. */
export interface ShellFfi {
  dlopen: typeof ffi.dlopen;
  CFunction: typeof ffi.CFunction;
  JSCallback: typeof ffi.JSCallback;
  read: typeof ffi.read;
  ptr: typeof ffi.ptr;
  toArrayBuffer: typeof ffi.toArrayBuffer;
  FfiUnsupported: typeof ffi.FfiUnsupported;
  encodeWide: typeof wide.encodeWide;
  decodeWide: typeof wide.decodeWide;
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
  function wideAt(address: Pointer): string {
    let length = 0;
    while (length < 4096 && f.read.u16(address, length * 2) !== 0) length++;
    return length ? f.decodeWide(f.toArrayBuffer(address, 0, length * 2), 0, length * 2) : "";
  }
  function takeWide(address: Pointer): string {
    try {
      return wideAt(address);
    } finally {
      ole32.CoTaskMemFree(address);
    }
  }
  return { ole32, ensureCom, vcall, release: (obj: Pointer) => void vcall(obj, 2, []), guid, wideAt, takeWide };
}
export type Com = ReturnType<typeof comHelpers>;

/**
 * Shell icons (.exe/.dll/.lnk/shell:) rendered at an exact pixel size. Tarve's `<Image src="x.exe">`
 * loads the 256 px jumbo icon and the GPU shrinks it to ~32 px without mipmaps, which leaves the
 * edges jagged. Here the system image list closest in size is read through GDI and reduced with an
 * area (box) filter in premultiplied alpha, so the GPU draws the pixels 1:1.
 */
export function shellIcons(f: ShellFfi, com: Com) {
  const { read, encodeWide } = f;
  const shell32 = f.dlopen("shell32.dll", {
    SHGetFileInfoW: { args: ["ptr", "u32", "ptr", "u32", "u32"], returns: "u64" },
    SHGetImageList: { args: ["i32", "ptr", "ptr"], returns: "i32" },
    SHParseDisplayName: { args: ["ptr", "ptr", "ptr", "u32", "ptr"], returns: "i32" },
    SHCreateItemFromParsingName: { args: ["ptr", "ptr", "ptr", "ptr"], returns: "i32" },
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
  /** Shell icon frame sizes (what .ico files carry and the shell renders without scaling). */
  const SOURCE_FRAMES = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];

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

  /** Reads a 32 bpp premultiplied DIB (what the shell hands out) as straight-alpha RGBA. */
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
      const a = anyAlpha ? px[o + 3]! : 255;
      if (!a) continue;
      const k = anyAlpha ? 255 / a : 1;
      rgba[o] = Math.min(255, Math.round(px[o + 2]! * k));
      rgba[o + 1] = Math.min(255, Math.round(px[o + 1]! * k));
      rgba[o + 2] = Math.min(255, Math.round(px[o]! * k));
      rgba[o + 3] = a;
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
   * The icon the shell itself draws for `path` (exe, lnk, shell:AppsFolder\\<AUMID>), through
   * IShellItemImageFactory: the path Explorer, Start and the taskbar use. It picks the icon frame (or
   * the Store app's targetsize asset) for the size and scales it with the shell's own filter.
   */
  function factoryIcon(path: string, size: number): Pixels | null {
    // The shell scales its nearest frame to the size asked for with a coarse filter: a 32 px frame
    // drawn at 30 px (24 px icons at 125 %) keeps stair-stepped edges. Asked at a standard frame
    // at least 1.5x as large (48 for 30) and area-filtered down here, edges come out smooth and the
    // small-size designs (cmd's prompt) are kept, which the 256 px frame would lose.
    const source = SOURCE_FRAMES.find((frame) => frame === size || frame >= size * 1.5) ?? 256;
    const group = iconGroupIndex(path);
    const px = group > 0 ? extractedIcon(path, group, source) : factoryImage(path, source);
    return px && px.width > size ? downscale(px, size) : px;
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
    const module = kernel32.LoadLibraryExW(encodeWide(path), null, LOAD_LIBRARY_AS_DATAFILE | LOAD_LIBRARY_AS_IMAGE_RESOURCE) as Pointer | null;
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
    const count = user32.PrivateExtractIconsW(encodeWide(path), index, size, size, new Uint8Array(handle.buffer), new Uint8Array(id.buffer), 1, 0);
    if (!count || count === 0xffffffff || !handle[0]) return null;
    try {
      return iconRgba(Number(handle[0]));
    } finally {
      user32.DestroyIcon(Number(handle[0]));
    }
  }

  function factoryImage(path: string, size: number): Pixels | null {
    com.ensureCom();
    const out = new BigUint64Array(1);
    if (shell32.SHCreateItemFromParsingName(encodeWide(path), null, IID_IShellItemImageFactory, new Uint8Array(out.buffer)) !== 0 || !out[0]) return null;
    const factory = Number(out[0]);
    try {
      out[0] = 0n;
      const dims = BigInt(size) | (BigInt(size) << 32n);
      // IShellItemImageFactory::GetImage(SIZE by value, flags, HBITMAP*): slot 3.
      if (com.vcall(factory, 3, ["u64", "u32", "ptr"], dims, SIIGBF_ICONONLY, new Uint8Array(out.buffer)) !== 0 || !out[0]) return null;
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
    const text = encodeWide(path);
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
  const wideText = (buffer: Uint8Array) => f.decodeWide(buffer.buffer, 0, buffer.length).replace(/\0.*$/s, "");

  /** A path with its %VARIABLES% expanded, as the shell reads a shortcut's icon location; "" when too long. */
  function expanded(path: string): string {
    if (!path.includes("%")) return path;
    const out = new Uint8Array(MAX_PATH * 2);
    const length = kernel32.ExpandEnvironmentStringsW(encodeWide(path), out, MAX_PATH);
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
        if (com.vcall(file, 5, ["ptr", "u32"], encodeWide(path), 0) !== 0) return null;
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

  return { shellIconPixels, iconSources };
}

/**
 * What tells a window's app apart as the taskbar groups it (services/windows.ts identityOf): the
 * AppUserModelID Explorer's resolver or the window's property store gives it, the program behind
 * an ID, and the program's name.
 */
export function shellIdentity(f: ShellFfi, com: Com) {
  const { read, encodeWide, decodeWide } = f;
  const { guid, vcall, release, ensureCom, wideAt, takeWide } = com;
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

  const CLSID_ApplicationResolver = guid("660B90C8-73A9-4B58-8CAE-355B7F55341B");
  const IID_IApplicationResolver8 = guid("DE25675A-72DE-44B4-9373-05170450C140");
  const IID_IShellItem = guid("43826D1E-E718-42EE-BC55-A1E261C37BFE");
  const IID_IPropertyStore = guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");
  const pkey = (fmtid: string, pid: number) => new Uint8Array([...guid(fmtid), pid & 0xff, (pid >> 8) & 0xff, 0, 0]);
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
    if (shell32.SHCreateItemFromParsingName(encodeWide(path), null, IID_IShellItem, new Uint8Array(out.buffer)) !== 0 || !out[0]) return "";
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
    if (shell32.SHGetPropertyStoreFromParsingName(encodeWide(path), null, 0 /* GPS_DEFAULT */, IID_IPropertyStore, new Uint8Array(out.buffer)) !== 0 || !out[0]) {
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
    if (!version.VerQueryValueW(block, encodeWide(path), new Uint8Array(out.buffer), new Uint8Array(len.buffer)) || !out[0] || !len[0]) return null;
    return { at: Number(out[0]), length: len[0]! };
  }
  function fileDescription(exe: string): string {
    const key = exe.toLowerCase();
    const hit = descriptions.get(key);
    if (hit !== undefined) return hit;
    let name = "";
    try {
      const path = encodeWide(exe);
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
            name = decodeWide(f.toArrayBuffer(value.at, 0, value.length * 2), 0, value.length * 2).replace(/\0.*$/s, "").trim();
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

  return { appIdForWindow, appIdForShortcut, windowAppId, knownFolderPath, itemValues, programOfAppId, fileDescription };
}

export type ShellLookups = ReturnType<typeof shellIcons> & ReturnType<typeof shellIdentity>;

export type Job =
  | { op: "icon"; path: string; px: number }
  /** The window's AppUserModelID: Explorer's resolver first when `resolver`, then its property store. */
  | { op: "windowId"; hwnd: number; resolver: boolean }
  | { op: "program"; id: string }
  | { op: "description"; exe: string };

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
  }
}

type Fs = Pick<typeof import("node:fs"), "readFileSync" | "writeFileSync" | "renameSync" | "statSync" | "mkdirSync" | "readdirSync" | "unlinkSync">;

/**
 * The worker's loop. Lookups for windows and names go before icons, so a new window is grouped
 * while a start-up's icons are still being read. Icons of programs and their shortcuts are kept in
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
  const FORMAT = 2;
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
      fs.writeFileSync(`${file}.tmp`, data);
      fs.renameSync(`${file}.tmp`, file);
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
      const value = answer(cached, request.job) as Pixels | string | null;
      replies.push({ seq: request.seq, value });
      if (value && typeof value === "object") transfer.push(value.rgba.buffer as ArrayBuffer);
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
