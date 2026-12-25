// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Copy paths (FR-FILE-006 AC-10): the absolute path of every selected entry, one per line, in the order of the listing,
// with no separator after the last one. An entry of another computer is written as the address the panel uses for it
// (`wsh://<connection>/<path>`, formatRemoteUri), so it names the file and the connection. A row of the flat result
// list holds its own full path, so each of its lines is complete whatever folder it comes from.

import { isLocalConnName } from "@/util/util";
import { formatRemoteUri } from "@/util/waveutil";

// A folder's path may come with the separator it was listed with: it is not part of the name.
function withoutTrailingSeparator(path: string): string {
    if (path.length <= 1 || !path.endsWith("/")) {
        return path;
    }
    return path.replace(/\/+$/, "") || "/";
}

export function pathText(path: string, conn: string): string {
    const clean = withoutTrailingSeparator(path);
    return isLocalConnName(conn) ? clean : formatRemoteUri(clean, conn);
}

export function pathsText(paths: string[], conn: string): string {
    return paths.map((path) => pathText(path, conn)).join("\n");
}
