// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The browser panel's navigation row (FR-SHELL-012, DS-SHELL-012): the page's address with its connection, its load
// state and the header's end buttons, in place of a block header.

import { OptMagnifyButton } from "@/app/block/blockutil";
import { IconButton } from "@/app/element/iconbutton";
import { uxCloseBlock } from "@/app/store/keymodel";
import { isMacOS } from "@/util/platformutil";
import { cn, useAtomValueSafe } from "@/util/util";
import { useAtomValue } from "jotai";
import { useEffect, useRef, useState } from "react";
import { openCommandPanelFromTrigger } from "../command-panel/command-panel-store";
import { DownloadPill } from "../downloads/download-pill";
import { faviconsAtom } from "../favicon/favicon-store";
import { HeaderCloseButton } from "../header/header-close-button";
import { contentBoxWidth } from "../header/header-fold";
import { useT } from "../i18n/i18n";
import { formatShortcutById } from "../shortcuts/format";
import { SidebarModel } from "../sidebar/sidebar-store";
import { openTopField } from "../sidebar/top-field-store";
import { MoltenButton } from "../suite/button";
import { DominoLoader } from "../suite/suite";
import { CarpetHeaderButton } from "../view360/view360-places";
import { BookmarkAddButton, BookmarksPanelButton } from "./bookmark-buttons";
import { browserIconClass, engineName } from "./browser-engine";
import { tabFaviconSrc, TabLoad } from "./browser-loading";
import {
    addressOfPage,
    BrowserState,
    BrowserTab,
    browserTabTitle,
    isStartPage,
    shownAddress,
    toBrowserUrl,
} from "./browser-model";
import { AgentTabMarker, EngineButton, ShareButton } from "./browser-nav-buttons";
import type { BrowserViewModel } from "./browser-view-model";
import { CommentButton } from "./comment-button";
import { ConnectionButton } from "./connection-button";
import { shownAddressHost, shownHost } from "./lookalike";
import { needsLocalAsk, type LocalPages } from "./local-page";
import { PageAddressFrame } from "./page-address-frame";
import { PrivateModeTag } from "./private-page-mark";
import { isPrivateStartPage } from "./private-page";
import { TestContextChip } from "./test-context";

// A tab's favicon, or the falling dominoes in the working colour while its page loads; a page that failed shows a warning.
function TabIcon({ load, failed }: { load: TabLoad; failed: boolean }) {
    const t = useT();
    const [broken, setBroken] = useState<string>(null);
    const icons = useAtomValue(faviconsAtom);
    const favicon = tabFaviconSrc(load, icons);
    if (load?.loading) {
        return (
            <span
                role="progressbar"
                aria-label={t("browser.tabs.loading")}
                className="molten-browser-tab-icon flex items-center justify-center"
            >
                <DominoLoader className="mt-dominos-icon text-[var(--mt-state-working)]" />
            </span>
        );
    }
    if (failed) {
        return (
            <i
                aria-label={t("browser.tabs.failed")}
                className="fa fa-solid fa-triangle-exclamation molten-browser-tab-icon"
            />
        );
    }
    if (favicon == null || broken === favicon) {
        return <i className="fa fa-solid fa-globe molten-browser-tab-icon" />;
    }
    return (
        <img
            src={favicon}
            alt=""
            draggable={false}
            onError={() => setBroken(favicon)}
            className="molten-browser-tab-icon object-contain"
        />
    );
}

// The header's end buttons (DS-SHELL-092, #2489): Bookmarks, the 360 view button, the command panel trigger, magnify
// and close, in this order, all shown at rest and at full opacity (browser.css), whether or not the panel has the focus.
function BrowserPanelButtons({ model, tab }: { model: BrowserViewModel; tab: BrowserTab }) {
    const t = useT();
    const node = model.layoutNode;
    const magnified = useAtomValue(model.nodeModel.isMagnified);
    const panelOpen = useAtomValue(model.bookmarkPanelAtom);
    const ephemeral = useAtomValueSafe(node.isEphemeral);
    const numLeafs = useAtomValueSafe(node.numLeafs) ?? 1;
    const addToLayout: IconButtonDecl = {
        elemtype: "iconbutton",
        icon: "circle-plus",
        title: t("browser.panel.addToLayout"),
        click: () => node.addEphemeralNodeToLayout?.(),
    };
    const commands: IconButtonDecl = {
        elemtype: "iconbutton",
        icon: "sliders",
        title: t("browser.panel.commands", { shortcut: formatShortcutById("command-panel") }),
        click: (e) => openCommandPanelFromTrigger(model.blockId, (e.target as Element)?.closest?.("button")),
    };
    // The row's tools no longer fade in a panel without focus (FR-BRW-025; FR-SHELL-086 fades the other panels' end
    // buttons). Close, the carpet button and the command panel trigger never fold; Magnify folds in step 3 and
    // Bookmarks in step 4, into the "⋯" (browser-row-folds.ts).
    return (
        <div className="molten-browser-panel-buttons flex h-full shrink-0 items-center gap-0.5 px-1.5">
            {tab != null ? (
                <BookmarksPanelButton
                    open={panelOpen}
                    onClick={() => model.toggleBookmarkPanel()}
                    className="molten-fold-4"
                />
            ) : null}
            <CarpetHeaderButton blockId={model.blockId} />
            <span data-role="command-panel-trigger" className="flex">
                <IconButton decl={commands} />
            </span>
            {ephemeral ? (
                <IconButton decl={addToLayout} />
            ) : (
                <span className={cn("flex", !magnified && "molten-fold-3")}>
                    <OptMagnifyButton
                        magnified={magnified}
                        toggleMagnify={() => model.toggleMagnify()}
                        disabled={numLeafs <= 1}
                    />
                </span>
            )}
            <HeaderCloseButton
                magnified={magnified}
                onClose={() => uxCloseBlock(model.blockId)}
                className="molten-browser-close"
            />
        </div>
    );
}

// The page's site in the panel's row (FR-SHELL-083, #1187): its full address shows in the sidebar's top field while
// the panel has the focus, where it is edited (a click or ⌘L). The right click keeps the old tab's menu. It keeps
// room for the start of the host in a narrow panel (FR-SHELL-109): "g…" told nothing.
function PageAddress({ model, tab }: { model: BrowserViewModel; tab: BrowserTab }) {
    const t = useT();
    const loads = useAtomValue(model.loads.loadsAtom);
    const errors = useAtomValue(model.errors.errorsAtom);
    const list = useAtomValue(model.engines.listAtom);
    const copied = useAtomValue(model.linkCopy.copiedAtom);
    const connection = useAtomValue(model.connectionViewAtom);
    if (tab == null) {
        return null;
    }
    // A host that mixes scripts shows in its xn-- form (FR-BRW-024 AC6); the button beside it replaces the tab's icon
    // while it shows, but a page still loading keeps its loader.
    const hold = model.lookalike.holdOf(tab.id);
    const host = isPrivateStartPage(tab.url)
        ? t("browser.private.address")
        : isStartPage(tab.url)
          ? t("browser.start.address")
          : shownHost(browserTabTitle({ id: tab.id, url: tab.url }) || tab.url, hold != null) || tab.url;
    const shownUrl = shownAddressHost(addressOfPage(tab.url), hold != null);
    const iconHidden = connection != null && !loads[tab.id]?.loading;
    const keys = formatShortcutById("top-field");
    const copyable = addressOfPage(tab.url) !== "";
    return (
        <PageAddressFrame
            copy={
                copyable
                    ? {
                          copied,
                          copyLabel: t("browser.address.copy"),
                          copiedLabel: t("browser.address.copied"),
                          onCopy: () => model.copyTabLink(tab.id),
                      }
                    : null
            }
        >
            <MoltenButton
                type="button"
                variant="ghost"
                className="flex h-6 min-w-0 flex-1 items-center gap-1.5 px-1.5 py-0"
                data-tip={`${shownUrl || host}\n${t("browser.address.title", { keys })}`}
                aria-label={t("browser.address.label", { address: shownUrl || host })}
                data-testid="browser-address"
                onClick={() => {
                    model.nodeModel.focusNode();
                    openTopField(model.blockId);
                }}
                onContextMenu={(e) => {
                    e.stopPropagation();
                    model.showTabMenu(e, tab);
                }}
            >
                {tab.engine ? (
                    <i
                        aria-label={t("browser.tabs.openedIn", { browser: engineName(tab.engine, list) })}
                        className={cn(browserIconClass(tab.engine), "molten-browser-tab-icon text-accent")}
                    />
                ) : iconHidden ? null : (
                    <TabIcon load={loads[tab.id]} failed={errors[tab.id]?.error != null} />
                )}
                <span className="min-w-0 truncate font-mono text-11">{host}</span>
            </MoltenButton>
        </PageAddressFrame>
    );
}

// The connection button just before the host (#1980, FR-BRW-023): a lock, or a warning with its word, for the shown tab.
function ConnectionControl({ model, tab }: { model: BrowserViewModel; tab: BrowserTab }) {
    const view = useAtomValue(model.connectionViewAtom);
    const states = useAtomValue(model.connection.statesAtom);
    const holds = useAtomValue(model.lookalike.holdsAtom);
    if (tab == null || view == null) {
        return null;
    }
    return (
        <ConnectionButton
            view={view}
            address={tab.url}
            state={states[tab.id] ?? null}
            hold={holds[tab.id] ?? null}
            onClearData={model.clearSiteDataOf(tab.id)}
        />
    );
}

export function BrowserNavBar({
    model,
    state,
    remembered,
}: {
    model: BrowserViewModel;
    state: BrowserState;
    // The files the developer chose to always open: the ask of FR-BRW-014 no longer holds them back.
    remembered?: LocalPages;
}) {
    const t = useT();
    const active = state.tabs.find((t) => t.id === state.activeId);
    const asking = needsLocalAsk(active, remembered ?? null);
    const [draft, setDraft] = useState(addressOfPage(active?.url));
    const [editing, setEditing] = useState(false);
    const loads = useAtomValue(model.loads.loadsAtom);
    const agentTabs = useAtomValue(model.agents.tabsAtom);
    const topField = useAtomValue(SidebarModel.getInstance().enabledAtom);
    const mode = useAtomValue(model.modeAtom);
    const loading = !active?.engine && !!loads[state.activeId]?.loading;
    useEffect(() => {
        if (!editing) {
            setDraft(addressOfPage(active?.url));
        }
    }, [active?.url, active?.id, editing]);
    const navButton = (
        icon: string,
        label: string,
        run: (e: React.MouseEvent) => void,
        title = label,
        className: string = null
    ) => (
        <MoltenButton
            type="button"
            variant="icon"
            aria-label={label}
            data-tip={title}
            onClick={run}
            disabled={!!active?.engine}
            className={cn("disabled:pointer-events-none", className)}
        >
            <i className={`fa fa-solid fa-${icon} text-12`} />
        </MoltenButton>
    );
    const rowRef = useRef<HTMLDivElement>(null);
    return (
        <div
            ref={rowRef}
            data-mode={mode ?? undefined}
            className="molten-browser-row relative flex h-8 shrink-0 items-center gap-1 border-b border-border px-1 overflow-hidden"
        >
            {navButton(
                "arrow-left",
                t("browser.nav.back"),
                () => model.activeWebview()?.canGoBack() && model.activeWebview().goBack()
            )}
            {navButton(
                "arrow-right",
                t("browser.nav.forward"),
                () => model.activeWebview()?.canGoForward() && model.activeWebview().goForward(),
                t("browser.nav.forward"),
                "molten-fold-3"
            )}
            {/* The Comment button (#2422) is in no focus-only or folding group: it is always shown. */}
            <CommentButton
                session={model.annotate}
                tab={active}
                remembered={remembered}
                onStart={() => model.startAnnotate(active.id)}
            />
            {/* Reload (Stop while the page loads) is always shown since #2489; it folds last, with Bookmarks. */}
            {loading
                ? navButton(
                      "xmark",
                      t("browser.nav.stop"),
                      () => model.reloadActive(false),
                      t("browser.nav.stopTitle"),
                      "molten-fold-4"
                  )
                : navButton(
                      "rotate-right",
                      t("browser.nav.reload"),
                      (e) => model.reloadActive(e.shiftKey),
                      t("browser.nav.reloadTitle", {
                          shortcut: formatShortcutById(isMacOS() ? "browser-reload" : "browser-reload-other"),
                          hardShortcut: formatShortcutById(
                              isMacOS() ? "browser-hard-reload" : "browser-hard-reload-other"
                          ),
                      }),
                      "molten-fold-4"
                  )}
            {/* The add-bookmark button (#2531) sits directly after Reload and folds with it. */}
            {active != null ? (
                <BookmarkAddButton
                    tabId={model.tabId}
                    pageUrl={active.url}
                    asking={asking}
                    className="molten-fold-4"
                    onClick={(e) => model.startBookmark(e.currentTarget, active)}
                />
            ) : null}
            <span className="mt-focus-only molten-fold-2 flex shrink-0 items-center">
                <TestContextChip
                    url={active?.url ?? ""}
                    onSwitch={(url) => model.navigate(url)}
                    onAnnotate={model.canAnnotate(active?.id) ? () => model.startAnnotate(active.id) : undefined}
                />
            </span>
            {mode != null ? <PrivateModeTag mode={mode} /> : null}
            <ConnectionControl model={model} tab={active} />
            {topField ? (
                <PageAddress model={model} tab={active} />
            ) : (
                // FR-SHELL-086: at rest the address reads centred after a link icon; editing it shows the input as is
                <div className="relative flex h-6 min-w-0 flex-1">
                    <input
                        ref={model.urlInputRef}
                        value={draft}
                        spellCheck={false}
                        onFocus={() => setEditing(true)}
                        onBlur={() => setEditing(false)}
                        onChange={(e) => setDraft(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === "Escape") {
                                setDraft(addressOfPage(active?.url));
                                e.currentTarget.blur();
                                return;
                            }
                            if (e.key !== "Enter") {
                                return;
                            }
                            const url = toBrowserUrl(draft);
                            if (url != null) {
                                model.navigate(url);
                            }
                            e.currentTarget.blur();
                        }}
                        className={cn(
                            "h-6 w-full min-w-0 cursor-text rounded-4 border border-transparent bg-transparent px-2 text-12 text-primary outline-none hover:border-border focus:border-accent",
                            !editing && draft && "text-transparent"
                        )}
                    />
                    {!editing && draft ? (
                        <span
                            aria-hidden
                            data-testid="browser-address-shown"
                            className="pointer-events-none absolute inset-0 flex min-w-0 items-center justify-center gap-1.5 px-2 text-12 text-primary"
                        >
                            <i className="fa fa-solid fa-link shrink-0 text-11 text-muted" />
                            <span className="truncate">{shownAddress(shownAddressHost(draft))}</span>
                        </span>
                    ) : null}
                </div>
            )}
            {active != null ? <AgentTabMarker model={model} agentTabs={agentTabs} tabId={active.id} /> : null}
            {/* The pill of a download that started in this panel (#1992): outside the focus-only buttons, so it shows. */}
            <DownloadPill blockId={model.blockId} />
            <div
                ref={model.layoutNode.dragHandleRef}
                onContextMenu={(e) => model.showPanelMenu(e)}
                onDoubleClick={() => model.toggleMagnify()}
                className={cn("molten-browser-drag h-full min-w-6", topField && "flex-1")}
            />
            {/* Share and Open in: the only tools the row keeps for the focus, the pointer over it and the keyboard focus
                (FR-BRW-025 AC3). They sit left of the end icons and keep their room while hidden, so nothing moves. */}
            <span
                className="mt-focus-only molten-fold-2 flex min-w-0 shrink items-center gap-1"
                data-testid="browser-focus-tools"
            >
                <ShareButton model={model} tab={active} />
                <EngineButton model={model} tab={active} />
            </span>
            <MoltenButton
                type="button"
                variant="icon"
                aria-label={t("browser.nav.more")}
                data-tip={t("browser.nav.more")}
                data-testid="browser-more"
                onClick={(e) => model.showOverflowMenu(e, active, contentBoxWidth(rowRef.current))}
                className="molten-fold-more"
            >
                <i className="fa fa-solid fa-ellipsis text-12" />
            </MoltenButton>
            <BrowserPanelButtons model={model} tab={active} />
            {loading ? (
                <div
                    role="progressbar"
                    aria-label={t("browser.nav.loadingPage")}
                    className="molten-browser-progress pointer-events-none absolute inset-x-0 -bottom-px h-0.5 overflow-hidden"
                >
                    <div className="molten-browser-progress-bar h-full w-1/3 bg-[var(--mt-state-working)]" />
                </div>
            ) : null}
        </div>
    );
}
