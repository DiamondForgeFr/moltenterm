// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the carpet's tab strip reads of a web page panel (FR-SHELL-125): its favicon once loaded (the copy Electron main
// kept, never the page's own address: #2045), the agent that opened
// it, and its page actions for the tab menu. Read from the panel's own view model (browser-view-model.ts), which keeps them
// in memory, so this file stays free of the browser's React code.

import { getBlockComponentModel } from "@/app/store/global";
import { atom, Atom } from "jotai";
import type { BrowserState, BrowserTab } from "../browser/browser-model";
import { MoltentermBrowserView } from "../browser/browser-model";
import { tabFaviconSrc, type TabLoad } from "../browser/browser-loading";
import type { BrowserTabActions } from "../browser/browser-tab-menu";
import { faviconsAtom } from "../favicon/favicon-store";
import { pageOpener, pageShareOf, type PageAgentTab, type PageShare } from "./carpet-tabs-model";

// The part of BrowserViewModel the strip uses.
export type CarpetPageModel = BrowserTabActions & {
    viewType: string;
    stateAtom: Atom<BrowserState>;
    // "private" or "discreet" for a private page (#2727).
    modeAtom?: Atom<string>;
    loads: { loadsAtom: Atom<Record<string, TabLoad>> };
    agents: { tabsAtom: Atom<Record<string, PageAgentTab>> };
    shareItems?: (tab: BrowserTab) => Promise<ContextMenuItem[]>;
};

// share (#1545, FR-SHELL-125 AC15): who can read or drive the panel's pages, from the panel's agent state (wavesrv's
// browser agent state and its events, the source of the library's Shared with agents), so it goes as soon as the
// access is removed.
export type CarpetPageFacts = { favicon: string; agentName: string; share?: PageShare };

export function carpetPageModel(blockId: string): CarpetPageModel {
    const vm = (blockId ? getBlockComponentModel(blockId)?.viewModel : null) as unknown as CarpetPageModel;
    if (vm?.viewType !== MoltentermBrowserView || vm.stateAtom == null) {
        return null;
    }
    return vm;
}

export function activePageTab(state: BrowserState): BrowserTab {
    return state?.tabs?.find((tab) => tab.id === state.activeId) ?? null;
}

function samePages(a: Record<string, CarpetPageFacts>, b: Record<string, CarpetPageFacts>): boolean {
    const ka = Object.keys(a);
    if (ka.length !== Object.keys(b).length) {
        return false;
    }
    return ka.every(
        (k) =>
            b[k] != null &&
            a[k].favicon === b[k].favicon &&
            a[k].agentName === b[k].agentName &&
            sameNames(a[k].share?.openedBy, b[k].share?.openedBy) &&
            sameNames(a[k].share?.sharedWith, b[k].share?.sharedWith)
    );
}

function sameNames(a: string[], b: string[]): boolean {
    const x = a ?? [];
    const y = b ?? [];
    return x.length === y.length && x.every((name, i) => name === y[i]);
}

// One atom per set of page blocks. It hands back the same object while no favicon nor opener changed, so a page's
// loading progress does not render the strip again.
export function makeCarpetPagesAtom(blockIds: string[]): Atom<Record<string, CarpetPageFacts>> {
    const models = blockIds.map((id) => [id, carpetPageModel(id)] as const).filter(([, model]) => model != null);
    let last: Record<string, CarpetPageFacts> = {};
    return atom((get) => {
        const next: Record<string, CarpetPageFacts> = {};
        for (const [blockId, model] of models) {
            const state = get(model.stateAtom);
            const loads = model.loads?.loadsAtom == null ? {} : get(model.loads.loadsAtom);
            const agentTabs = model.agents?.tabsAtom == null ? {} : get(model.agents.tabsAtom);
            const active = activePageTab(state);
            // A private or discreet page has no site icon in the strip: the tab shows its mode's icon (#2727).
            const mode = model.modeAtom == null ? null : get(model.modeAtom);
            next[blockId] = {
                favicon: active?.engine || mode != null ? null : tabFaviconSrc(loads?.[active?.id], get(faviconsAtom)),
                agentName: pageOpener(active?.id, agentTabs),
                share: pageShareOf(
                    (state?.tabs ?? []).map((tab) => tab.id),
                    agentTabs
                ),
            };
        }
        if (samePages(last, next)) {
            return last;
        }
        last = next;
        return next;
    });
}
