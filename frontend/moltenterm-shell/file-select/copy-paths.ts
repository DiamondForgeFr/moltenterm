// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Copy paths (FR-FILE-006 AC-10): the absolute path of every selected entry, one per line, in the order of the listing,
// with no separator after the last one. An entry of another computer is written as the address the panel uses for it
// (`wsh://<connection>/<path>`, formatRemoteUri), so it names the file and the connection. A row of the flat result
// list holds its own full path, so each of its lines is complete whatever folder it comes from.
//
// The listing of this computer names an entry below the home folder "~/..." (wavebase.ReplaceHomeDir): the text gets the
// home folder's own path instead, since it goes to a chat, a terminal or a mail where "~" means nothing. A connection's
// "~" stays as it is: its home folder is not ours to guess.

import { getApi } from "@/store/global";
import { isLocalConnName } from "@/util/util";
import { formatRemoteUri } from "@/util/waveutil";

// A folder's path may come with the separator it was listed with: it is not part of the name.
function withoutTrailingSeparator(path: string): string {
    if (path.length <= 1 || !path.endsWith("/")) {
        return path;
    }
    return path.replace(/\/+$/, "") || "/";
}

// This computer's home folder as the main process knows it, or "" when it cannot be read (a page with no application).
export function localHome(): string {
    try {
        return getApi()?.getHomeDir?.() ?? "";
    } catch {
        return "";
    }
}

function withHome(path: string, home: string): string {
    if (home === "" || (path !== "~" && !path.startsWith("~/"))) {
        return path;
    }
    return home.replace(/[\\/]+$/, "") + path.slice(1);
}

export function pathText(path: string, conn: string, home: string = localHome()): string {
    const clean = withoutTrailingSeparator(path);
    return isLocalConnName(conn) ? withHome(clean, home) : formatRemoteUri(clean, conn);
}

export function pathsText(paths: string[], conn: string, home: string = localHome()): string {
    return paths.map((path) => pathText(path, conn, home)).join("\n");
}
