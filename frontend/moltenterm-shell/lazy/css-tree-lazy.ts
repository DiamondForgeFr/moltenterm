// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// css-tree (about 0.3 MB) checks the URLs of a view or a tab's background (waveutil.ts) and the style of a vdom
// element. Almost no one sets a background with an image, so it loads when the first such background draws, not with
// every tab view (NFR-PERF-003, bundle.initialJsMB, #2846). The build fails if it reaches the entry again
// (entry-guard.ts). The loaded flag is an atom: a surface that draws a background reads it, so it draws again once
// the library is here.

import { globalStore } from "@/app/store/jotaiStore";
import type * as CssTreeModule from "css-tree";
import { atom, PrimitiveAtom } from "jotai";

type CssTree = typeof CssTreeModule;

export const CssTreeLoadedAtom = atom(false) as PrimitiveAtom<boolean>;

let loaded: CssTree = null;
let loading: Promise<CssTree> = null;

export function cssTreeNow(): CssTree {
    return loaded;
}

export function loadCssTree(): Promise<CssTree> {
    if (loading != null) {
        return loading;
    }
    loading = import("css-tree").then(
        (m) => {
            loaded = m;
            globalStore.set(CssTreeLoadedAtom, true);
            return m;
        },
        (e) => {
            // A chunk that did not load is asked for again by the next draw.
            loading = null;
            throw e;
        }
    );
    return loading;
}

// A background that names no URL is left to the browser as it is: only a URL needs checking. The test is wide on
// purpose (a "url" with or without a space before its parenthesis, any escape), so what it lets through cannot hold a
// URL the check would have looked at.
const NeedsCheck = /url\s*\(|\\/i;

export function backgroundNeedsCssTree(cssText: string): boolean {
    return NeedsCheck.test(cssText);
}
