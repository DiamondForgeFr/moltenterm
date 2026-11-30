// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The browser panel (FR-SHELL-007) on mock objects, in three frames: the start page under the two info bars, a page
// handed off to an installed browser, and a failed page. A fixed look to compare a refactor of the panel against.
// ?theme=light shows the light theme.

import { globalStore } from "@/app/store/jotaiStore";
import { loadAndPinWaveObject, makeORef, mockObjectForPreview } from "@/app/store/wos";
import { useEffect, useState } from "react";
import { browserMeta, MoltentermBrowserView, StartPageUrl } from "../../moltenterm-shell/browser/browser-model";
import { BrowserViewModel } from "../../moltenterm-shell/browser/browser-view-model";
import "../../moltenterm-shell/moltenterm-shell.css";
import { makeMockNodeModel } from "../mock/mock-node-model";
import { installPreviewRpc } from "../mock/preview-rpc";

if (new URLSearchParams(globalThis.location?.search).get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}

type FrameSpec = {
    blockId: string;
    tabs: { id: string; url: string; title?: string; engine?: string }[];
    notice?: string;
    searchNote?: string;
    failure?: { url: string; code: number; description: string };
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

export function BrowserPanelPreview() {
    return (
        <div className="flex flex-col gap-4 px-6 py-4">
            {Frames.map((spec) => (
                <BrowserFrame key={spec.blockId} spec={spec} />
            ))}
        </div>
    );
}
