export type CloseDestination = "cloud" | "local";

export interface CloseOutNotice {
  name: string;
  destination: CloseDestination;
}

type CloseOutResult = { ok: true } | { ok: false; message: string };

interface CloseOutOptions {
  destination: CloseDestination;
  snapshot: string;
  isCurrent: () => boolean;
  saveCloud: () => Promise<boolean>;
  flushLocal: () => Promise<unknown>;
  readLocal: () => string | null;
  downloadLocal: () => void;
}

// Redux Persist stores the top-level fields as JSON strings inside persist:root.
// A flush alone is not proof of a successful write (storage can be blocked or full).
export function persistedSnapshotMatches(raw: string | null, snapshot: string): boolean {
  try {
    if (raw === null) return false;
    const persisted = JSON.parse(raw);
    const expected = JSON.parse(snapshot);
    if (!persisted || !expected) return false;
    const sections = ["versions", "language", "meet", "registration", "lifting"];
    return sections.every(
      (key) => Object.prototype.hasOwnProperty.call(expected, key) && persisted[key] === JSON.stringify(expected[key]),
    );
  } catch {
    return false;
  }
}

export async function completeMeetCloseOut(options: CloseOutOptions): Promise<CloseOutResult> {
  const changed: CloseOutResult = { ok: false, message: "The meet changed during close out. Please try again." };
  try {
    if (!options.isCurrent()) return changed;
    if (options.destination === "cloud") {
      if (!(await options.saveCloud())) {
        return { ok: false, message: "Server save wasn't confirmed. Review the status below or save locally instead." };
      }
    } else {
      await options.flushLocal();
      if (!options.isCurrent()) return changed;
      if (!persistedSnapshotMatches(options.readLocal(), options.snapshot)) {
        return { ok: false, message: "The browser save could not be verified. Keep the meet open and try again." };
      }
      // A download request is not confirmation that the user actually kept the file.
      options.downloadLocal();
    }
    return options.isCurrent() ? { ok: true } : changed;
  } catch {
    return { ok: false, message: "Close out could not complete. Your current meet has not been cleared." };
  }
}
