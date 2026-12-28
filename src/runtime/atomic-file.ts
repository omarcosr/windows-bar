import { closeSync, fsyncSync, openSync, renameSync, writeFileSync } from "node:fs";

/**
 * Replaces the file at `path` with `text` whole: a crash or a power cut leaves the old file or the
 * new one, never a part of it. Throws when it could not, e.g. while another process (an antivirus,
 * a backup) holds the file; the old file is then left as it was. Each process writes its own
 * temporary file: two bars (runtime/bar.ts) writing the same file at once each replace it whole.
 */
export function writeFileAtomic(path: string, text: string): void {
  const temp = `${path}.${process.pid}.tmp`;
  const fd = openSync(temp, "w");
  try {
    writeFileSync(fd, text);
    // On disk before the rename, or a power cut could leave the new name on an empty file.
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temp, path);
}
