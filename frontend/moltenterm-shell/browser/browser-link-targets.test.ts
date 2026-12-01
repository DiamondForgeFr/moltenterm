// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Where a link from a terminal, an agent or the interface may land (#2727): never in a private or discreet panel, which
// is nobody's page to open another page in, and never the one links go to by default.

import * as WOS from "@/app/store/wos";
import { describe, expect, it } from "vitest";
import { linkTargetPanelsOfTab } from "./browser-routing";
import { BrowserModeMetaKey } from "./private-page";

function block(oid: string, meta: Record<string, any>) {
    WOS.updateWaveObject({
        updatetype: "update",
        otype: "block",
        oid,
        obj: { otype: "block", oid, version: 1, meta } as any,
    });
}

describe("the browser panels a link may land in (#2727)", () => {
    it("leaves a private panel and a discreet one out, and a terminal, and keeps the others in order", () => {
        block("page-1", { view: "molten-browser" });
        block("private-1", { view: "molten-browser", [BrowserModeMetaKey]: "private" });
        block("discreet-1", { view: "molten-browser", [BrowserModeMetaKey]: "discreet" });
        block("term-1", { view: "term" });
        block("page-2", { view: "molten-browser", [BrowserModeMetaKey]: "normal" });
        const tab = { blockids: ["private-1", "page-1", "discreet-1", "term-1", "page-2"] } as Tab;
        expect(linkTargetPanelsOfTab(tab)).toEqual(["page-1", "page-2"]);
    });

    it("has none when every panel of the tab is private, so a link opens a new panel", () => {
        block("only-private", { view: "molten-browser", [BrowserModeMetaKey]: "private" });
        expect(linkTargetPanelsOfTab({ blockids: ["only-private"] } as Tab)).toEqual([]);
    });
});
