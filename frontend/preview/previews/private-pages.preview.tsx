// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Private and discreet pages (#2727) on invented data, to compare with the validated mockup (pr-assets/mockups/2727)
// state by state: the two marks and the start page, the note after a restart, the "Privacy" entries of the page's menu,
// the confirmation before an open page goes discreet or private, the one before an agent reads a private page, and the
// carpet's tabs. The panel is the real one (BrowserViewModel and its view) on mock objects; nothing runs here, there is no
// backend and no webview. Hosts are invented.
//   ?frame=private|discreet|restart|menu|menu-discreet|convert-discreet|convert-private|ask-share|strip   one frame
//   &lang=fr and &theme=light as everywhere.

import { ContextMenuModel } from "@/app/store/contextmenu";
import { globalStore } from "@/app/store/jotaiStore";
import { loadAndPinWaveObject, makeORef, mockObjectForPreview } from "@/app/store/wos";
import { useEffect, useState } from "react";
import type { AgentTab } from "../../moltenterm-shell/browser/browser-agent";
import { browserMeta, MoltentermBrowserView } from "../../moltenterm-shell/browser/browser-model";
import { BrowserViewModel } from "../../moltenterm-shell/browser/browser-view-model";
import { BrowserModeMetaKey, PrivateStartUrl, type PrivateMode } from "../../moltenterm-shell/browser/private-page";
import { I18nModel, t } from "../../moltenterm-shell/i18n/i18n";
import { anchoredMenuEvent, buttonMenuAnchor } from "../../moltenterm-shell/menu/menu-anchor";
import { MenuHost } from "../../moltenterm-shell/menu/menu-host";
import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import { MoltenButton } from "../../moltenterm-shell/suite/button";
import "../../moltenterm-shell/suite/button.css";
import { CarpetStrip, StripHandlers } from "../../moltenterm-shell/view360/carpet-tabs";
import { rovingColumnId, stripLayout } from "../../moltenterm-shell/view360/carpet-tabs-model";
import {
    attentionByBlock,
    buildRadarTicks,
    radarPitchPx,
    type RadarBlockFacts,
    type RadarColumnInput,
} from "../../moltenterm-shell/view360/radar-model";
import "../../moltenterm-shell/view360/radar.css";
import { makeMockNodeModel } from "../mock/mock-node-model";
import { installPreviewRpc } from "../mock/preview-rpc";

const query = new URLSearchParams(globalThis.location?.search);
if (query.get("lang")) {
    I18nModel.getInstance().setLanguageSetting(query.get("lang"));
}
if (query.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}
const OnlyFrame = query.get("frame");

const Site = "https://app.facturo.example/";
const Partition = "moltenterm-private-preview";

type FrameSpec = {
    id: string;
    title: string;
    mode: PrivateMode;
    url: string;
    // The start page lays its two blocks side by side from 1100 px of panel, as every page of the suite does.
    width?: number;
    height?: number;
    restarted?: boolean;
    // The question open over the page: "discreet" and "private" ask to convert it, "share" asks before an agent reads it.
    ask?: "discreet" | "private" | "share";
    // The page is shared with an agent, which the conversion's question says ends.
    sharedWith?: string;
    // The "⋯" menu open over the page.
    menu?: boolean;
};

const Frames: FrameSpec[] = [
    {
        id: "private",
        title: "A private page on its start page",
        mode: "private",
        url: PrivateStartUrl,
        width: 1180,
        height: 500,
    },
    { id: "discreet", title: "A discreet page, still signed in", mode: "discreet", url: Site },
    {
        id: "restart",
        title: "After a restart",
        mode: "private",
        url: PrivateStartUrl,
        restarted: true,
        width: 1180,
        height: 500,
    },
    { id: "menu", title: "Menu of a normal page", mode: null, url: Site, menu: true, height: 330 },
    { id: "menu-discreet", title: "Menu of a discreet page", mode: "discreet", url: Site, menu: true, height: 330 },
    {
        id: "convert-discreet",
        title: "Go discreet",
        mode: null,
        url: Site,
        ask: "discreet",
        sharedWith: "Victoire",
        height: 470,
    },
    {
        id: "convert-private",
        title: "Go private",
        mode: null,
        url: Site,
        ask: "private",
        sharedWith: "Victoire",
        height: 400,
    },
    {
        id: "ask-share",
        title: "Share a private page with an agent",
        mode: "private",
        url: "https://compte.banque-sud.example/",
        ask: "share",
        height: 400,
    },
];

installPreviewRpc("preview-private-tab");

// Electron main makes the session of a private panel; here it answers at once, so the panel mounts as it does in the app.
Object.assign((globalThis as any).window?.api ?? {}, {
    moltentermPrivateSession: async (_blockId: string, request: { mode: PrivateMode }) => ({
        partition: Partition,
        mode: request.mode,
        fresh: false,
    }),
});

async function loadBlock(spec: FrameSpec, blockId: string): Promise<void> {
    const state = { tabs: [{ id: `tab-${spec.id}`, url: spec.url }], activeId: `tab-${spec.id}` };
    const meta: Record<string, any> = { view: MoltentermBrowserView, ...browserMeta(state, spec.mode) };
    if (spec.mode != null) {
        meta[BrowserModeMetaKey] = spec.mode;
    }
    mockObjectForPreview<Block>(`block:${blockId}`, { otype: "block", oid: blockId, version: 1, meta } as Block);
    await loadAndPinWaveObject<Block>(makeORef("block", blockId));
}

function makeModel(spec: FrameSpec, blockId: string): BrowserViewModel {
    const nodeModel = makeMockNodeModel({ nodeId: `${blockId}-node`, blockId });
    const model = new BrowserViewModel({ blockId, nodeModel, tabModel: null, waveEnv: null });
    const tabId = `tab-${spec.id}`;
    // The panel reads the page it shows from its state: a private panel keeps the real address in memory only.
    model.setState({
        tabs: [{ id: tabId, url: spec.url, title: spec.mode == null ? "Facturo" : "" }],
        activeId: tabId,
    });
    if (spec.mode != null) {
        globalStore.set(model.partitionAtom, Partition);
    }
    if (spec.restarted) {
        globalStore.set(model.restartedAtom, true);
    }
    if (spec.sharedWith) {
        const tab: AgentTab = {
            browsertabid: tabId,
            agentname: spec.sharedWith,
            origin: "shared",
            state: "idle",
        };
        globalStore.set(model.agents.tabsAtom, { [tabId]: tab });
    }
    if (spec.ask === "discreet" || spec.ask === "private") {
        model.askConvert(spec.ask, tabId);
    }
    if (spec.ask === "share") {
        void model.confirmPrivate("share", "Victoire", tabId);
    }
    return model;
}

function MenuButton({ model }: { model: BrowserViewModel }) {
    const open = (e: React.MouseEvent<HTMLButtonElement>) => {
        const tab = model.state().tabs[0];
        const items = [
            { label: t("browser.tabMenu.copyLink"), icon: "link" },
            ...(model.privacyMenuItems(tab).length > 0 ? [{ type: "separator" as const }] : []),
            ...model.privacyMenuItems(tab),
        ];
        ContextMenuModel.getInstance().showContextMenu(items, anchoredMenuEvent(e, buttonMenuAnchor(e.currentTarget)));
    };
    useEffect(() => {
        const timer = setTimeout(
            () => document.querySelector<HTMLElement>('[data-testid="private-menu"]')?.click(),
            400
        );
        return () => clearTimeout(timer);
    }, []);
    return (
        <div className="absolute right-3 top-1">
            <MoltenButton
                variant="icon"
                size="sm"
                type="button"
                aria-label="More"
                data-testid="private-menu"
                onClick={open}
            >
                <span aria-hidden="true">…</span>
            </MoltenButton>
        </div>
    );
}

function Frame({ spec }: { spec: FrameSpec }) {
    const blockId = `preview-private-${spec.id}`;
    const [model, setModel] = useState<BrowserViewModel>(null);
    useEffect(() => {
        let cancelled = false;
        loadBlock(spec, blockId).then(() => {
            if (!cancelled) {
                setModel(makeModel(spec, blockId));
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
        <div className="flex flex-col gap-1">
            <div className="text-12 font-semibold">{spec.title}</div>
            <div
                className="relative flex overflow-hidden rounded-6 border border-border bg-[var(--mt-surface-1)]"
                style={{ width: spec.width ?? 1000, height: spec.height ?? 430 }}
                data-testid={`private-preview-${spec.id}`}
            >
                <View blockId={blockId} blockRef={{ current: null }} contentRef={{ current: null }} model={model} />
                {spec.menu ? <MenuButton model={model} /> : null}
            </div>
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

// The carpet's tab strip with a normal page, a private one and a discreet one: the two last are named by their mode and
// wear its icon, whatever they show.
function ModeStrip() {
    const attention = attentionByBlock({}, [], {});
    const pages: { title: string; icon: string }[] = [
        { title: "Facturo", icon: "globe" },
        { title: t("browser.private.titlePrivate"), icon: "user-secret" },
        { title: t("browser.private.titleDiscreet"), icon: "eye-slash" },
    ];
    const columns: RadarColumnInput[] = [];
    const facts: Record<string, RadarBlockFacts> = {};
    pages.forEach((page, i) => {
        const blockId = `preview-private-strip-${i}`;
        columns.push({ columnId: `c${i}`, leaves: [{ nodeId: `n${i}`, blockId }] });
        facts[blockId] = {
            view: MoltentermBrowserView,
            agent: false,
            title: page.title,
            attention: attention[blockId] ?? null,
            icon: page.icon,
        };
    });
    const ticks = buildRadarTicks(columns, facts, ["c1"]);
    const availPx = 640;
    return (
        <div className="flex flex-col gap-1">
            <div className="text-12 font-semibold">The carpet's tabs</div>
            <div
                className="flex items-center gap-2 rounded-6 border border-border bg-[var(--mt-surface-1)] px-3 py-2"
                style={{ width: availPx }}
                data-testid="private-preview-strip"
            >
                <div className="mt-radar" style={{ position: "relative" }}>
                    <CarpetStrip
                        ticks={ticks}
                        layout={stripLayout(ticks.length, availPx)}
                        pitch={radarPitchPx(ticks.length, availPx)}
                        focusedColumnId="c1"
                        rovingColumnId={rovingColumnId(ticks, "c1")}
                        pages={{}}
                        drag={null}
                        scrubbing={false}
                        handlers={StripHandlerStubs}
                    />
                </div>
            </div>
        </div>
    );
}

export function PrivatePagesPreview() {
    const [ready, setReady] = useState(false);
    useEffect(() => setReady(true), []);
    if (!ready) {
        return null;
    }
    const frames = Frames.filter((spec) => OnlyFrame == null || spec.id === OnlyFrame);
    return (
        <>
            <MenuHost />
            <div className="flex flex-col gap-4 px-6 py-4">
                {frames.map((spec) => (
                    <Frame key={spec.id} spec={spec} />
                ))}
                {OnlyFrame == null || OnlyFrame === "strip" ? <ModeStrip /> : null}
            </div>
        </>
    );
}
