// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the panel draws over, or instead of, a tab's webview: the page handed off to an installed browser, the
// placeholder of a page that reloads (#459), the start page, the error page and the lookalike warning.

import { Button } from "@/app/element/button";
import { getSettingsKeyAtom } from "@/app/store/global";
import { cn } from "@/util/util";
import { useAtomValue } from "jotai";
import { lazy, Suspense } from "react";
import { faviconsAtom } from "../favicon/favicon-store";
import { useT } from "../i18n/i18n";
import { DominoLoader } from "../suite/suite";
import { browserIconClass, EngineApp, engineName, siteEngine } from "./browser-engine";
import { BrowserErrorPage } from "./browser-error-page";
import { tabFaviconSrc } from "./browser-loading";
import { BrowserTab, isStartPage } from "./browser-model";
import { BrowserStartPage } from "./browser-start-page";
import type { BrowserViewModel } from "./browser-view-model";
import { LookalikePage } from "./lookalike-page";
import { isPrivateStartPage } from "./private-page";

// What a handed-off entry shows: the page lives in the installed browser, with the ways back.
export function HandoffPage({ model, tab }: { model: BrowserViewModel; tab: BrowserTab }) {
    const t = useT();
    const list = useAtomValue(model.engines.listAtom);
    const sites = useAtomValue(getSettingsKeyAtom("browser:sites"));
    const name = engineName(tab.engine, list);
    const routed = siteEngine(sites, tab.url);
    const always = routed.engine !== "" && routed.engine !== EngineApp;
    return (
        <div className="molten-browser-handoff absolute inset-0 flex items-center justify-center overflow-auto p-6">
            <div className="flex max-w-[460px] flex-col items-center gap-3 text-center">
                <i className={cn(browserIconClass(tab.engine), "text-icon-20 text-accent")} />
                <div className="text-13 leading-5 text-primary">{t("browser.tabs.openedIn", { browser: name })}</div>
                {tab.title ? <div className="max-w-full truncate text-12 text-primary">{tab.title}</div> : null}
                <div className="max-w-full truncate text-12 text-secondary" data-tip={tab.url}>
                    {tab.url}
                </div>
                <div className="text-12 text-muted">
                    {t("browser.handoff.keeps", { browser: name })}
                    {always ? " " + t("browser.handoff.alwaysThere", { site: routed.site }) : ""}
                </div>
                <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                    <Button className="!h-7 !px-3 !text-12" onClick={() => model.bringForward(tab.id)}>
                        {t("browser.menu.bringForward", { browser: name })}
                    </Button>
                    <Button className="outlined grey !h-7 !px-3 !text-12" onClick={() => model.reopenInBrowser(tab.id)}>
                        {t("browser.handoff.reopen")}
                    </Button>
                    <Button className="ghost grey !h-7 !px-3 !text-12" onClick={() => model.openHere(tab.id)}>
                        {t("browser.menu.openHere")}
                    </Button>
                </div>
            </div>
        </div>
    );
}

// A discarded page coming back (#459): its tab's favicon and title over the reloading webview, until it has loaded.
export function ReloadingPlaceholder({ model, tab }: { model: BrowserViewModel; tab: BrowserTab }) {
    const t = useT();
    const loads = useAtomValue(model.loads.loadsAtom);
    const icons = useAtomValue(faviconsAtom);
    if (tab == null || tab.engine) {
        return null;
    }
    const favicon = tabFaviconSrc(loads[tab.id], icons);
    return (
        <div
            role="status"
            className="molten-browser-reloading pointer-events-none absolute inset-0 flex items-center justify-center bg-background"
        >
            <div className="flex max-w-[360px] flex-col items-center gap-2 text-center">
                {favicon ? (
                    <img src={favicon} alt="" draggable={false} className="h-5 w-5 object-contain" />
                ) : (
                    <i className="fa fa-solid fa-globe text-icon-20 text-secondary" />
                )}
                {tab.title ? <div className="max-w-full truncate text-12 text-primary">{tab.title}</div> : null}
                <div className="text-12 text-muted">
                    <DominoLoader className="mr-1.5" />
                    {t("browser.reloading")}
                </div>
            </div>
        </div>
    );
}

// MoltenTerm's start page, drawn over the shown tab's empty page while it stays on it (FR-SHELL-111).
export function ActiveStartPage({ model, tabId }: { model: BrowserViewModel; tabId: string }) {
    const state = useAtomValue(model.stateAtom);
    const tab = state.tabs.find((t) => t.id === tabId);
    if (tab == null || tab.engine || !isStartPage(tab.url)) {
        return null;
    }
    return <BrowserStartPage />;
}

// The start page of a private or discreet panel (#2727), drawn over the shown tab's empty page while it stays on it. It
// loads the first time a private panel shows, so the code stays out of the JS every tab view loads up front.
const PrivateStartPage = lazy(() => import("./private-start-page").then((m) => ({ default: m.PrivateStartPage })));

export function ActivePrivateStartPage({ model, tabId }: { model: BrowserViewModel; tabId: string }) {
    const state = useAtomValue(model.stateAtom);
    const mode = useAtomValue(model.modeAtom);
    const tab = state.tabs.find((t) => t.id === tabId);
    if (mode == null || tab == null || tab.engine || !isPrivateStartPage(tab.url)) {
        return null;
    }
    return (
        <Suspense fallback={null}>
            <PrivateStartPage mode={mode} />
        </Suspense>
    );
}

// The shown tab's failed page, drawn over its webview (DS-SHELL-092); the failed URL stays in the address bar.
export function ActiveErrorPage({ model, tabId }: { model: BrowserViewModel; tabId: string }) {
    const errors = useAtomValue(model.errors.errorsAtom);
    const entry = errors[tabId];
    if (entry?.error == null || model.findTab(tabId)?.engine) {
        return null;
    }
    return (
        <BrowserErrorPage
            error={entry.error}
            retrying={!!entry.retrying}
            onRetry={() => model.retryTab(tabId)}
            onStartDevServer={() => model.startDevServer()}
        />
    );
}

// The warning of a navigation held as a lookalike domain, drawn over the shown tab's page (#2482, FR-BRW-024).
export function ActiveLookalikePage({ model, tabId }: { model: BrowserViewModel; tabId: string }) {
    const holds = useAtomValue(model.lookalike.holdsAtom);
    const hold = holds[tabId];
    if (hold == null) {
        return null;
    }
    return (
        <LookalikePage
            hold={hold}
            onBack={() => model.lookalikeBack(tabId)}
            onContinue={() => model.lookalikeContinue(tabId)}
        />
    );
}
