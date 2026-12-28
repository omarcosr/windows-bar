import { messageWindow, type MessageWindow } from "@tarve/core";
import { dlopen, ptr, toArrayBuffer, type Pointer } from "./ffi";

/**
 * A window showing a picture drawn in JS, which UpdateLayeredWindow places, sizes and draws in one
 * call: no frame shows the picture in one place and the window in another, and nothing is drawn
 * but what changed. The pointer goes through it (WS_EX_TRANSPARENT); it never activates. It lives on
 * a messageWindow's thread, which answers what Windows sends it.
 */

const user32 = dlopen("user32.dll", {
  GetDC: { args: ["ptr"], returns: "ptr" },
  ReleaseDC: { args: ["ptr", "ptr"], returns: "i32" },
  UpdateLayeredWindow: { args: ["ptr", "ptr", "ptr", "ptr", "ptr", "ptr", "u32", "ptr", "u32"], returns: "i32" },
  UpdateLayeredWindowIndirect: { args: ["ptr", "ptr"], returns: "i32" },
  ShowWindow: { args: ["ptr", "i32"], returns: "i32" },
  SetWindowPos: { args: ["ptr", "i64", "i32", "i32", "i32", "i32", "u32"], returns: "i32" },
});
const gdi32 = dlopen("gdi32.dll", {
  CreateCompatibleDC: { args: ["ptr"], returns: "ptr" },
  CreateDIBSection: { args: ["ptr", "ptr", "u32", "ptr", "ptr", "u32"], returns: "ptr" },
  SelectObject: { args: ["ptr", "ptr"], returns: "ptr" },
  DeleteObject: { args: ["ptr"], returns: "i32" },
  DeleteDC: { args: ["ptr"], returns: "i32" },
});
const U = user32.symbols;
const G = gdi32.symbols;

const EX_STYLE = 0x80000 /* WS_EX_LAYERED */ | 0x20 /* WS_EX_TRANSPARENT */ | 0x80 /* WS_EX_TOOLWINDOW */ | 0x8000000 /* WS_EX_NOACTIVATE */ | 0x8; /* WS_EX_TOPMOST */
const SWP = 0x1 /* NOSIZE */ | 0x2 /* NOMOVE */ | 0x10; /* NOACTIVATE */

const bytes = (a: Int32Array) => new Uint8Array(a.buffer);

export class LayeredWindow {
  readonly #window: MessageWindow;
  readonly hwnd: Pointer;
  #dc: Pointer | null = null;
  #bitmap: Pointer | null = null;
  #pixels = new Uint32Array(0);
  #stride = 0;
  #rows = 0;
  #shown = false;
  readonly #at = new Int32Array(2);
  readonly #size = new Int32Array(2);
  readonly #from = new Int32Array(2);
  readonly #dirty = new Int32Array(4);
  /** UPDATELAYEREDWINDOWINFO, 64-bit. */
  readonly #info = new BigUint64Array(10);
  /** BLENDFUNCTION: AC_SRC_OVER, the picture's own alpha (AC_SRC_ALPHA). */
  readonly #blend = new Uint8Array([0, 0, 255, 1]);

  constructor(title: string) {
    this.#window = messageWindow({ windowName: title, exStyle: EX_STYLE, onMessage: () => {} });
    this.hwnd = Number(this.#window.hwnd) as Pointer;
  }

  get shown() {
    return this.#shown;
  }

  /** A picture of at least `width` × `height` px to draw the next frame into: premultiplied 0xAARRGGBB, `stride` px a row; null where Windows gives none. */
  picture(width: number, height: number): { pixels: Uint32Array; stride: number } | null {
    if ((width > this.#stride || height > this.#rows) && !this.#make(Math.max(width, this.#stride), Math.max(height, this.#rows))) return null;
    return { pixels: this.#pixels, stride: this.#stride };
  }

  #make(width: number, height: number) {
    this.#free();
    const screen = U.GetDC(null) as Pointer;
    const dc = G.CreateCompatibleDC(screen) as Pointer | null;
    U.ReleaseDC(null, screen);
    const info = new Int32Array(10);
    info[0] = 40;
    info[1] = width;
    // Top-down rows.
    info[2] = -height;
    new Uint16Array(info.buffer).set([1, 32], 6);
    const bits = new BigUint64Array(1);
    const bitmap = dc ? (G.CreateDIBSection(dc, bytes(info), 0, new Uint8Array(bits.buffer), null, 0) as Pointer | null) : null;
    if (!dc || !bitmap || !bits[0]) {
      if (bitmap) G.DeleteObject(bitmap);
      if (dc) G.DeleteDC(dc);
      return false;
    }
    G.SelectObject(dc, bitmap);
    this.#dc = dc;
    this.#bitmap = bitmap;
    this.#pixels = new Uint32Array(toArrayBuffer(bits[0]!, 0, width * height * 4));
    this.#stride = width;
    this.#rows = height;
    return true;
  }

  /**
   * Shows what was drawn into the picture's top-left `width` × `height` at (x, y) on the screen, device
   * px; shown anew right behind `behind`. `dirty`: only that part of it changed (its px in the window),
   * and the window keeps its place and size.
   */
  show(x: number, y: number, width: number, height: number, behind: Pointer, dirty?: { left: number; top: number; right: number; bottom: number }) {
    if (!this.#dc) return;
    if (dirty && this.#shown && this.#at[0] === x && this.#at[1] === y && this.#size[0] === width && this.#size[1] === height) {
      this.#dirty.set([dirty.left, dirty.top, dirty.right, dirty.bottom]);
      const info = this.#info;
      info.fill(0n);
      info[0] = 80n;
      info[2] = BigInt(ptr(this.#at));
      info[3] = BigInt(ptr(this.#size));
      info[4] = BigInt(this.#dc as unknown as number);
      info[5] = BigInt(ptr(this.#from));
      info[7] = BigInt(ptr(this.#blend));
      info[8] = 2n /* ULW_ALPHA */;
      info[9] = BigInt(ptr(this.#dirty));
      // The place and size go too: without them Windows takes the call and draws nothing of it.
      U.UpdateLayeredWindowIndirect(this.hwnd, new Uint8Array(info.buffer));
      return;
    }
    this.#at.set([x, y]);
    this.#size.set([width, height]);
    U.UpdateLayeredWindow(this.hwnd, null, bytes(this.#at), bytes(this.#size), this.#dc, bytes(this.#from), 0, this.#blend, 2 /* ULW_ALPHA */);
    if (this.#shown) return;
    this.#shown = true;
    U.SetWindowPos(this.hwnd, BigInt(behind as unknown as number), 0, 0, 0, 0, SWP | 0x40 /* SHOWWINDOW */);
  }

  /** Puts it right behind `behind` again: another window shown there may have come between. */
  restack(behind: Pointer) {
    if (this.#shown) U.SetWindowPos(this.hwnd, BigInt(behind as unknown as number), 0, 0, 0, 0, SWP);
  }

  hide() {
    if (!this.#shown) return;
    this.#shown = false;
    U.ShowWindow(this.hwnd, 0 /* SW_HIDE */);
  }

  #free() {
    if (this.#dc) G.DeleteDC(this.#dc);
    if (this.#bitmap) G.DeleteObject(this.#bitmap);
    this.#dc = this.#bitmap = null;
    // Its px went with it.
    this.#pixels = new Uint32Array(0);
    this.#stride = this.#rows = 0;
  }

  dispose() {
    this.hide();
    this.#free();
    this.#window.dispose();
  }
}
