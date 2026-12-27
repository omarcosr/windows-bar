import type { BarMaterial } from "../src/config";

/** A material in a mode, as the harnesses draw it; `tag` names its pictures. */
export interface Look {
  material: BarMaterial;
  light: boolean;
  tag: string;
}

/**
 * `--looks default:dark,light:light,ice:light,...`: the materials and modes a harness draws its
 * pictures in. Without it the dark default and white pearl ("dark", "white"), as before.
 */
export function looksFrom(argv: string[]): Look[] {
  const i = argv.indexOf("--looks");
  if (i < 0)
    return [
      { material: "default", light: false, tag: "dark" },
      { material: "pearl", light: false, tag: "white" },
    ];
  return (argv[i + 1] ?? "")
    .split(",")
    .filter(Boolean)
    .map((look) => {
      const [material, mode = "dark"] = look.split(":");
      return { material: material as BarMaterial, light: mode === "light", tag: `${material}-${mode}` };
    });
}

/** The desktop behind a harness's panel: light under a light one, as Windows' light wallpapers are. */
export const DESK = { dark: "linear-gradient(160deg, #23324a, #0e131b 70%)", white: "linear-gradient(160deg, #e6edf6, #c3d2e5 70%)" };
