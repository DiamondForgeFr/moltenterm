// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The listing of this computer names an entry below the home folder "~/...", and the window hands that name to the main
// process as it got it. Main reads it as this home folder's own path before it does anything with it. A file of its own, with
// no electron import, so the calls that need it (open, reveal, trash, copy a file) share one rule and a test loads it alone.

// The path with a leading "~" or "~/" read as `home`; null for a value that is not a text or is empty. Only the user's own
// home: "~name/..." is not expanded and stays a relative path, which every caller refuses. With no home folder to read it
// against, a "~" path is null rather than a path of the root.
export function expandNativeHome(value: unknown, home: string, platform: string): string {
    if (typeof value !== "string" || value === "") return null;
    const startsWithHome = value === "~" || value.startsWith("~/") || (platform === "win32" && value.startsWith("~\\"));
    if (!startsWithHome) return value;
    if (typeof home !== "string" || home === "") return null;
    if (value === "~") return home;
    return home.replace(/[\\/]$/, "") + value.slice(1);
}
