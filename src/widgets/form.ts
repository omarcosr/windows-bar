/**
 * Which form the widgets being rendered take. The dock on a side edge draws them minimal and the
 * hover peek (menu/widget-peek.tsx) draws the hovered one in full, from the same mounted widget.
 * Each window's view sets it at the start of its render: a window compiles its whole tree in one
 * synchronous pass, so every Tile in that pass reads its own window's form.
 */
let full = false;

export function setFullForm(on: boolean) {
  full = on;
}

export function fullForm() {
  return full;
}

let dark = false;

/** Set the same way: the window being rendered shows widgets on the central's dark cards, whatever the bar is made of. */
export function setDarkCards(on: boolean) {
  dark = on;
  paper = false;
}

let paper = false;

/** Set the same way, after setDarkCards: the window being rendered is painted in a light colour. */
export function setPaper(on: boolean) {
  paper = on;
}

export const onPaper = () => paper;

/** Draws `draw` in the bar's own colours, for a picture of the bar in the central. */
export function asOnBar<T>(draw: () => T): T {
  const was = dark;
  dark = false;
  try {
    return draw();
  } finally {
    dark = was;
  }
}

export function darkCards() {
  return dark;
}
