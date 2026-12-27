import { readFileSync } from "node:fs";
import file from "../assets/icon.png";

/**
 * The app's icon for an Image, drawn from memory. As a path, the built exe's embedded file is drawn
 * from the copy Tarve extracts once to %TEMP%\tarve-assets: a temp cleanup that removes it while the
 * bar runs leaves the image blank and an "Image '…' not found" error.
 */
export const appIcon = { bytes: readFileSync(file), mediaType: "image/png" };
