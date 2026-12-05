// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The browser panel (FR-SHELL-007) on mock objects, in eight frames: the start page under the two info bars, a page
// handed off to an installed browser, a failed page, and the sign-in a page behind HTTP authentication asks for (#2726:
// an https host, a plain http one, a refused try, a proxy, and a tab an agent drives), then the carpet's tab strip with
// the mark of a panel that waits for a sign-in. A fixed look to compare a refactor of the panel against. Hosts are
// invented. ?theme=light shows the light theme; ?frame=<blockId suffix> shows one frame, for the screenshots.

import { globalStore } from "@/app/store/jotaiStore";
import { loadAndPinWaveObject, makeORef, mockObjectForPreview } from "@/app/store/wos";
import { useEffect, useState } from "react";
import { browserMeta, MoltentermBrowserView, StartPageUrl } from "../../moltenterm-shell/browser/browser-model";
import { BrowserViewModel } from "../../moltenterm-shell/browser/browser-view-model";
import type { AgentTab } from "../../moltenterm-shell/browser/browser-agent";
import type { HttpAuthAsk } from "../../moltenterm-shell/browser/http-auth";
import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import "../../moltenterm-shell/suite/button.css";
import "../../moltenterm-shell/view360/radar.css";
import { CarpetStrip, StripHandlers } from "../../moltenterm-shell/view360/carpet-tabs";
import { rovingColumnId, stripLayout } from "../../moltenterm-shell/view360/carpet-tabs-model";
import {
    attentionByBlock,
    buildRadarTicks,
    RadarBlockFacts,
    RadarColumnInput,
    radarPitchPx,
} from "../../moltenterm-shell/view360/radar-model";
import { makeMockNodeModel } from "../mock/mock-node-model";
import { installPreviewRpc } from "../mock/preview-rpc";

if (new URLSearchParams(globalThis.location?.search).get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}

const OnlyFrame = new URLSearchParams(globalThis.location?.search).get("frame");

type FrameSpec = {
    blockId: string;
    tabs: { id: string; url: string; title?: string; engine?: string }[];
    notice?: string;
    searchNote?: string;
    failure?: { url: string; code: number; description: string };
    signIn?: HttpAuthAsk;
    // An agent drives the tab, and the control bar says what it waits for.
    agent?: string;
};

const SignInBase: HttpAuthAsk = {
    requestid: "preview-signin",
    host: "intranet.exemple.dev",
    proxy: false,
    scheme: "https",
    site: "",
    refused: false,
    left: 3,
    user: "",
};

const Frames: FrameSpec[] = [
    {
        blockId: "preview-browser-start",
        tabs: [{ id: "start", url: StartPageUrl }],
        notice: "This page opened in the in-app browser.",
        searchNote: "Brave Search",
    },
    {
        blockId: "preview-browser-handoff",
        tabs: [{ id: "handoff", url: "https://example.org/docs/getting-started", title: "Getting started", engine: "firefox" }],
    },
    {
        blockId: "preview-browser-failed",
        tabs: [{ id: "failed", url: "https://missing.example.invalid/", title: "missing.example.invalid" }],
        failure: { url: "https://missing.example.invalid/", code: -105, description: "ERR_NAME_NOT_RESOLVED" },
    },
    {
        blockId: "preview-browser-signin",
        tabs: [{ id: "signin", url: "https://intranet.exemple.dev/", title: "intranet.exemple.dev" }],
        signIn: SignInBase,
    },
    {
        blockId: "preview-browser-signin-http",
        tabs: [{ id: "signin-http", url: "http://recette.exemple.dev:8080/", title: "recette.exemple.dev" }],
        signIn: { ...SignInBase, requestid: "preview-signin-http", host: "recette.exemple.dev:8080", scheme: "http" },
    },
    {
        blockId: "preview-browser-signin-refused",
        tabs: [{ id: "signin-refused", url: "https://intranet.exemple.dev/", title: "intranet.exemple.dev" }],
        signIn: { ...SignInBase, requestid: "preview-signin-refused", refused: true, left: 2, user: "camille.martin" },
    },
    {
        blockId: "preview-browser-signin-proxy",
        tabs: [{ id: "signin-proxy", url: "https://docs.exemple.dev/", title: "docs.exemple.dev" }],
        signIn: {
            ...SignInBase,
            requestid: "preview-signin-proxy",
            host: "proxy.exemple.dev:3128",
            proxy: true,
            site: "docs.exemple.dev",
        },
    },
    {
        blockId: "preview-browser-signin-agent",
        tabs: [{ id: "signin-agent", url: "https://intranet.exemple.dev/", title: "intranet.exemple.dev" }],
        signIn: { ...SignInBase, requestid: "preview-signin-agent" },
        agent: "Claude",
    },
];

installPreviewRpc("preview-browser-tab");

// The panel reads its tabs from its block's meta when it is built, as it does in the window, where the block is loaded
// before its view: a mock object resolves on a later tick, so the block is loaded first.
async function loadBlock(spec: FrameSpec): Promise<void> {
    const state = { tabs: spec.tabs, activeId: spec.tabs[0].id };
    mockObjectForPreview<Block>(`block:${spec.blockId}`, {
        otype: "block",
        oid: spec.blockId,
        version: 1,
        meta: { view: MoltentermBrowserView, ...browserMeta(state) },
    } as Block);
    await loadAndPinWaveObject<Block>(makeORef("block", spec.blockId));
}

function makeModel(spec: FrameSpec): BrowserViewModel {
    const nodeModel = makeMockNodeModel({ nodeId: `${spec.blockId}-node`, blockId: spec.blockId });
    const model = new BrowserViewModel({ blockId: spec.blockId, nodeModel, tabModel: null, waveEnv: null });
    if (spec.notice) {
        model.showNotice(spec.notice);
    }
    if (spec.searchNote) {
        globalStore.set(model.searchNoteAtom, spec.searchNote);
    }
    if (spec.failure) {
        model.errors.noteFailure(spec.tabs[0].id, spec.failure);
    }
    if (spec.agent) {
        const tab: AgentTab = {
            browsertabid: spec.tabs[0].id,
            agentname: spec.agent,
            origin: "opened",
            state: "active",
            action: "Went to intranet.exemple.dev",
        };
        globalStore.set(model.agents.tabsAtom, { [tab.browsertabid]: tab });
    }
    if (spec.signIn) {
        model.httpAuth.add(spec.tabs[0].id, spec.signIn);
    }
    return model;
}

function BrowserFrame({ spec }: { spec: FrameSpec }) {
    const [model, setModel] = useState<BrowserViewModel>(null);
    useEffect(() => {
        let cancelled = false;
        loadBlock(spec).then(() => {
            if (!cancelled) {
                setModel(makeModel(spec));
            }
        });
        return () => {
            cancelled = true;
        };
    }, [spec]);
    if (model == null) {
        return null;
    }
    const View = model.viewComponent;
    return (
        <div
            className="relative flex overflow-hidden rounded-6 border border-border bg-[var(--mt-surface-1)]"
            style={{ width: 1000, height: 430 }}
            data-testid={`browser-preview-${spec.blockId}`}
        >
            <View
                blockId={spec.blockId}
                blockRef={{ current: null }}
                contentRef={{ current: null }}
                model={model}
            />
        </div>
    );
}

const NoHandler = () => {};
const StripHandlerStubs: StripHandlers = {
    go: NoHandler,
    close: NoHandler,
    menu: NoHandler,
    add: NoHandler,
    hover: NoHandler,
    unhover: NoHandler,
    tabPointerDown: NoHandler,
    tabPointerMove: NoHandler,
    tabPointerUp: NoHandler,
    windowEnter: NoHandler,
    windowLeave: NoHandler,
    windowPointerDown: NoHandler,
    windowPointerMove: NoHandler,
    windowPointerUp: NoHandler,
};

// The carpet's tab strip with three panels, the first one in view; the third is a page that waits for the developer's
// sign-in (its model holds one question), so its tab carries the pulsing mark of what waits for an answer, out of sight.
function SignInStrip() {
    const waiting = { "preview-browser-signin-hidden": 1 };
    const attention = attentionByBlock({}, [], waiting);
    const names = ["~/project", "Brokk's notes", "intranet.exemple.dev"];
    const columns: RadarColumnInput[] = [];
    const facts: Record<string, RadarBlockFacts> = {};
    names.forEach((title, i) => {
        const blockId = i === 2 ? "preview-browser-signin-hidden" : `preview-strip-${i}`;
        columns.push({ columnId: `c${i}`, leaves: [{ nodeId: `n${i}`, blockId }] });
        facts[blockId] = {
            view: i === 0 ? "term" : MoltentermBrowserView,
            agent: false,
            title,
            attention: attention[blockId] ?? null,
            icon: i === 0 ? "terminal" : "globe",
        };
    });
    const ticks = buildRadarTicks(columns, facts, ["c0"]);
    const availPx = 640;
    return (
        <div
            className="flex items-center gap-2 rounded-6 border border-border bg-[var(--mt-surface-1)] px-3 py-2"
            style={{ width: availPx }}
            data-testid="browser-preview-signin-strip"
        >
            <div className="mt-radar" style={{ position: "relative" }}>
                <CarpetStrip
                    ticks={ticks}
                    layout={stripLayout(ticks.length, availPx)}
                    pitch={radarPitchPx(ticks.length, availPx)}
                    focusedColumnId="c0"
                    rovingColumnId={rovingColumnId(ticks, "c0")}
                    pages={{}}
                    drag={null}
                    scrubbing={false}
                    handlers={StripHandlerStubs}
                />
            </div>
        </div>
    );
}

export function BrowserPanelPreview() {
    const frames = Frames.filter((spec) => OnlyFrame == null || spec.blockId === `preview-browser-${OnlyFrame}`);
    return (
        <div className="flex flex-col gap-4 px-6 py-4">
            {frames.map((spec) => (
                <BrowserFrame key={spec.blockId} spec={spec} />
            ))}
            {OnlyFrame == null || OnlyFrame === "signin-strip" ? <SignInStrip /> : null}
        </div>
    );
}
