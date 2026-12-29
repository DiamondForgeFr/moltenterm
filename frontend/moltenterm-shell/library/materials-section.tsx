// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The library's Materials section (FR-MAT-002, FR-MAT-019): the materials of a project by day, pinned ones on top, as
// dense rows (a 56 x 36 thumbnail, the title, where it comes from and its state) with the viewer of the selected one
// beside them (#3004). A row is renamed in place, pinned, opened in a view of the workspace (or shown when already open),
// shown in its folder, its link copied, its copy deleted with Undo. The arrows move through the list and the viewer
// follows, Space opens the quick look, Escape closes it. A section too narrow for the two side by side shows one pane at
// a time: the viewer covers the list once a row is chosen.

import { ContextMenuModel } from "@/app/store/contextmenu";
import { atoms, createBlock, getApi } from "@/app/store/global";
import * as WOS from "@/app/store/wos";
import { useWaveObjectValue } from "@/app/store/wos";
import { RpcApi } from "@/app/store/wshclientapi";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { getWebServerEndpoint } from "@/util/endpoints";
import { cn, fireAndForget, makeIconClass } from "@/util/util";
import { atom, useAtomValue } from "jotai";
import { Ellipsis, Pin } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BrowserActiveMetaKey, MoltentermBrowserView, readBrowserState } from "../browser/browser-model";
import { openInBrowserPanel } from "../browser/browser-routing";
import { TFunction, t as tNow, useLocale, useT, useTCount } from "../i18n/i18n";
import { MoltentermNotifications } from "../notifications-store";
import { SidebarModel } from "../sidebar/sidebar-store";
import { isProjectTab } from "../sidebar/view-pins-model";
import { ViewPins } from "../sidebar/view-pins-store";
import { StateMark } from "../state-mark";
import { MoltenButton } from "../suite/button";
import { EmptyLine } from "../suite/empty-line";
import { GroupHeader } from "../suite/group-header";
import { InlineConfirm } from "../suite/inline-confirm";
import { Tag } from "../suite/labels";
import { PopoverSurface } from "../suite/popover";
import { DominoLoader } from "../suite/suite";
import { useTabIdentity } from "../tab-identity-ui";
import { when } from "../time-format";
import { showToast } from "../toast-store";
import { logoUrl, pathBaseName, readWorkspaceProject } from "../workspace-project";
import { readProjectFacts } from "../workspace-project-store";
import { libraryAddAsk } from "./library-model";
import { LibraryPrefs } from "./library-prefs";
import {
    ActiveScope,
    groupMaterials,
    linkHost,
    makeOpenPanelLookup,
    Material,
    materialAt,
    materialCopied,
    MaterialCopyCommand,
    MaterialDeleteCopyCommand,
    materialDisplayTitle,
    materialFolderPath,
    materialKeepOffer,
    MaterialKindDocument,
    MaterialKindPage,
    materialLinkedFiles,
    MaterialOpen,
    MaterialOpenedCommand,
    materialOpenPlan,
    materialOriginKey,
    MaterialPinCommand,
    MaterialPlace,
    materialProjectName,
    MaterialRenameCommand,
    MaterialRestoreCommand,
    materialsInScope,
    materialSizeText,
    MaterialsNoProject,
    materialsProjectName,
    MaterialsRecoverCommand,
    MaterialsRecovered,
    MaterialsRecoverTimeoutMs,
    MaterialsRoute,
    MaterialsScope,
    MaterialsView,
    materialTitleIsHost,
    MaterialUndoMs,
    materialVersion,
    materialVisual,
    newMaterialsCount,
    OpenPanel,
    otherProjects,
    recoveredParts,
    renamedTitle,
    ScopeProject,
    validScope,
} from "./materials-model";
import {
    EmptySearch,
    markRanges,
    type MaterialsSearch,
    narrowGroups,
    searchAgents,
    type SearchHit,
    searchIsActive,
    searchMaterials,
    searchQuery,
    searchSummary,
} from "./materials-search";
import { MaterialsSearchField } from "./materials-search-field";
import { HitLine, Marked, NoMatch, SearchSummary } from "./materials-search-parts";
import { kindIconOf, MaterialViewer, QuickLook, ViewerActions, ViewerClosed } from "./materials-viewer";
import { MaterialsViewerMinWidth, neighborId, viewerKeyAction } from "./materials-viewer-model";
import { type KeywordCount, knownKeywords, MaterialInfo } from "./materials-viewer-seam";
import type { ImageZoom } from "./materials-viewer-stages";
import { MaterialFormTag } from "./materials-viewer-tags";
import { useMaterialsProjects, useMaterialsScope } from "./use-materials-all";

const CallTimeoutMs = 5000;
const PreviewView = "preview";

function callMaterials<T>(command: string, data: Record<string, any>): Promise<T> {
    return TabRpcClient.wshRpcCall(command, data, { route: MaterialsRoute, timeout: CallTimeoutMs });
}

function closeLibrary() {
    SidebarModel.getInstance().closeLibrary();
}

function parentFolder(path: string): string {
    const i = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
    return i > 0 ? path.slice(0, i) : path;
}

function showInFolder(path: string) {
    if (!path) {
        return;
    }
    getApi().openNativePath(parentFolder(path));
}

async function copyText(text: string, doneKey: string): Promise<void> {
    try {
        await navigator.clipboard.writeText(text);
        showToast({ kind: "success", title: tNow(doneKey) });
    } catch (e) {
        showToast({ kind: "error", title: tNow("library.materials.copyFailed"), message: String(e) });
    }
}

// ---------- The drawer ----------

// The drawer of the workspace the developer is in, kept current by the registry's event (scoped to the drawer).
export { useMaterialsDrawer } from "./use-materials-drawer";

// The grey count on the section's entry (AC12): it goes when the section opens, and what is seen while it is open
// stays seen. When it was last seen is a setting (library-prefs.ts), the same in every view and after a restart.
export function useMaterialsNewCount(view: MaterialsView, open: boolean): number {
    const project = view?.project?.key ?? "";
    const prefs = LibraryPrefs.getInstance();
    const seenAll = useAtomValue(prefs.seenAtom);
    const seen = seenAll[project] ?? 0;
    useEffect(() => {
        if (!open || view == null) {
            return;
        }
        const mark = () => {
            prefs.markSeen(project, Date.now(), newMaterialsCount(view.materials, prefs.seenAt(project)) > 0);
        };
        mark();
        return mark;
    }, [open, project, view]);
    return open ? 0 : newMaterialsCount(view?.materials, seen);
}

// ---------- Where a material is open ----------

type ShownPanel = OpenPanel;

// The panels of the workspace's views that show a page or a file, as the store has them.
function useOpenPanels(workspaceId: string): ShownPanel[] {
    const panelsAtom = useMemo(
        () =>
            atom((get) => {
                const ws = get(WOS.getWaveObjectAtom<Workspace>(WOS.makeORef("workspace", workspaceId)));
                const rtn: ShownPanel[] = [];
                for (const tabId of ws?.tabids ?? []) {
                    const tab = get(WOS.getWaveObjectAtom<Tab>(WOS.makeORef("tab", tabId)));
                    for (const blockId of tab?.blockids ?? []) {
                        const block = get(WOS.getWaveObjectAtom<Block>(WOS.makeORef("block", blockId)));
                        const view = block?.meta?.view;
                        if (view === MoltentermBrowserView) {
                            const tabs = readBrowserState(
                                block.meta as Record<string, any>,
                                block.meta?.url ?? ""
                            ).tabs;
                            rtn.push({
                                blockId,
                                tabId,
                                view,
                                urls: tabs.map((b) => b.url),
                            });
                        } else if (view === PreviewView && block.meta?.file) {
                            rtn.push({ blockId, tabId, view, file: block.meta.file });
                        }
                    }
                }
                return rtn;
            }),
        [workspaceId]
    );
    return useAtomValue(panelsAtom);
}

function browserTabOf(panel: ShownPanel, link: string): string {
    if (panel.view !== MoltentermBrowserView || !link) {
        return null;
    }
    const block = WOS.getObjectValue<Block>(WOS.makeORef("block", panel.blockId));
    const clean = (u: string) => (u ?? "").replace(/#.*$/, "").replace(/\/+$/, "");
    return (
        readBrowserState(block?.meta as Record<string, any>, "").tabs.find((b) => clean(b.url) === clean(link))?.id ??
        null
    );
}

async function showPanel(workspaceId: string, panel: ShownPanel, link: string): Promise<void> {
    closeLibrary();
    const browserTabId = browserTabOf(panel, link);
    if (browserTabId) {
        await RpcApi.SetMetaCommand(TabRpcClient, {
            oref: WOS.makeORef("block", panel.blockId),
            meta: { [BrowserActiveMetaKey]: browserTabId } as MetaType,
        });
    }
    await MoltentermNotifications.getInstance().goTo({
        workspaceid: workspaceId,
        tabid: panel.tabId,
        blockid: panel.blockId,
    });
}

function blockDefOf(plan: MaterialOpen): BlockDef {
    if (plan?.how === "browser") {
        return { meta: { view: MoltentermBrowserView, url: plan.url } as MetaType };
    }
    if (plan?.how === "preview") {
        return { meta: { view: PreviewView, file: plan.path } as MetaType };
    }
    return null;
}

// Places already told to the registry in this window: the section reports what it sees each time it shows.
const toldPlaces = new Set<string>();

function samePlace(a: MaterialPlace, b: MaterialPlace): boolean {
    return (
        a != null &&
        b != null &&
        a.workspaceid === b.workspaceid &&
        a.tabid === b.tabid &&
        (a.workspace ?? "") === (b.workspace ?? "") &&
        (a.view ?? "") === (b.view ?? "")
    );
}

// The registry remembers the last view a material was open in, so a card can say where it lived once it is closed.
function recordPlace(m: Material, place: MaterialPlace) {
    if (m == null || !place?.workspaceid || !place.tabid || !place.view || samePlace(m.lastopened, place)) {
        return;
    }
    const key = [m.project, m.id, place.workspaceid, place.tabid, place.workspace, place.view].join("\u0000");
    if (toldPlaces.has(key)) {
        return;
    }
    toldPlaces.add(key);
    fireAndForget(async () => {
        try {
            await callMaterials(MaterialOpenedCommand, { project: m.project, id: m.id, place });
        } catch (e) {
            toldPlaces.delete(key);
            console.log("library: material place", e);
        }
    });
}

// In the view the developer is in: after its panels, so to the right of the agent (DS-REV-012); nothing moves.
async function openHere(plan: MaterialOpen): Promise<void> {
    closeLibrary();
    if (plan.how === "browser") {
        await openInBrowserPanel(plan.url);
        return;
    }
    await createBlock(blockDefOf(plan));
}

function openInNewView(plan: MaterialOpen) {
    closeLibrary();
    getApi().createTab(blockDefOf(plan));
}

// Opens at once what opens outside a view: a document in its application, a page without its online version in its
// folder. True when done.
function openOutsideView(plan: MaterialOpen): boolean {
    if (plan?.how === "native") {
        getApi().openNativePath(plan.path);
        return true;
    }
    if (plan?.how === "folder") {
        showInFolder(plan.path);
        return true;
    }
    return false;
}

// ---------- Actions ----------

async function renameMaterial(m: Material, title: string): Promise<void> {
    try {
        await callMaterials(MaterialRenameCommand, { project: m.project, id: m.id, title: renamedTitle(title) });
    } catch (e) {
        showToast({ kind: "error", title: tNow("library.materials.renameFailed"), message: String(e?.message ?? e) });
    }
}

async function pinMaterial(m: Material, pinned: boolean): Promise<void> {
    try {
        await callMaterials(MaterialPinCommand, { project: m.project, id: m.id, pinned });
    } catch (e) {
        showToast({ kind: "error", title: tNow("library.materials.pinFailed"), message: String(e?.message ?? e) });
    }
}

async function keepCopy(m: Material, anyway: boolean): Promise<void> {
    try {
        await callMaterials(MaterialCopyCommand, {
            project: m.project,
            id: m.id,
            requested: true,
            allowsecret: anyway,
        });
        showToast({ kind: "success", title: tNow("library.materials.kept") });
    } catch (e) {
        showToast({ kind: "error", title: tNow("library.materials.keepFailed"), message: String(e?.message ?? e) });
    }
}

// Delete removes the copy only (AC11): to the materials trash, with Undo for 10 seconds.
async function deleteCopy(m: Material): Promise<void> {
    let trashId: string;
    try {
        trashId = (
            await callMaterials<{ trashid: string }>(MaterialDeleteCopyCommand, {
                project: m.project,
                id: m.id,
            })
        )?.trashid;
    } catch (e) {
        showToast({ kind: "error", title: tNow("library.materials.deleteFailed"), message: String(e?.message ?? e) });
        return;
    }
    if (!trashId) {
        return;
    }
    const title = m.title;
    showToast({
        kind: "info",
        title: tNow("library.materials.deleted", { title }),
        message: tNow("library.materials.deletedSub"),
        text: () => ({
            title: tNow("library.materials.deleted", { title }),
            message: tNow("library.materials.deletedSub"),
            actionLabels: { undo: tNow("library.materials.undo") },
        }),
        dismissMs: MaterialUndoMs,
        actions: [
            {
                id: "undo",
                label: tNow("library.materials.undo"),
                run: async () => {
                    try {
                        await callMaterials(MaterialRestoreCommand, { project: m.project, trashid: trashId });
                    } catch (e) {
                        showToast({
                            kind: "error",
                            title: tNow("library.materials.undoFailed"),
                            message: String(e?.message ?? e),
                        });
                    }
                },
            },
        ],
    });
}

type RowHandlers = {
    onRename: (m: Material) => void;
    onOpen: (m: Material, plan: MaterialOpen) => void;
    onDelete: (m: Material) => void;
};

// The row menu ("..." and the right click, AC10, mockup b).
function showMaterialMenu(e: React.MouseEvent, m: Material, handlers: RowHandlers, locale: string) {
    const copied = materialCopied(m);
    const folder = materialFolderPath(m);
    const keep = materialKeepOffer(m);
    const copyPlan: MaterialOpen =
        copied && m.copypath && m.kind !== MaterialKindPage
            ? m.kind === MaterialKindDocument
                ? { how: "native", path: m.copypath }
                : { how: "preview", path: m.copypath }
            : null;
    const items: ContextMenuItem[] = [
        { label: tNow("library.materials.menu.rename"), accelerator: "F2", click: () => handlers.onRename(m) },
        {
            label: tNow(m.pinned ? "library.materials.menu.unpin" : "library.materials.menu.pin"),
            click: () => fireAndForget(() => pinMaterial(m, !m.pinned)),
        },
        { type: "separator" },
        {
            label: tNow("library.materials.menu.openOnline"),
            visible: !!m.link,
            click: () => handlers.onOpen(m, { how: "browser", url: m.link }),
        },
        {
            label: tNow("library.materials.menu.openCopy"),
            visible: copyPlan != null,
            click: () => handlers.onOpen(m, copyPlan),
        },
        {
            label: tNow("library.materials.menu.showInFolder"),
            visible: !!folder,
            click: () => showInFolder(folder),
        },
        {
            label: tNow("library.materials.menu.copyLink"),
            visible: !!m.link,
            click: () => fireAndForget(() => copyText(m.link, "library.materials.linkCopied")),
        },
        {
            label: tNow("library.materials.menu.copyPath"),
            visible: copied && !!m.copypath,
            click: () => fireAndForget(() => copyText(m.copypath, "library.materials.pathCopied")),
        },
        {
            label:
                keep === "keepanyway"
                    ? tNow("library.materials.menu.keepAnyway")
                    : tNow("library.materials.menu.keepCopy", { size: materialSizeText(m.size, locale) || "?" }),
            visible: keep != null,
            click: () => fireAndForget(() => keepCopy(m, keep === "keepanyway")),
        },
        { type: "separator" },
        { label: tNow("library.materials.menu.delete"), destructive: true, click: () => handlers.onDelete(m) },
    ];
    ContextMenuModel.getInstance().showContextMenu(items, e);
}

// ---------- Search past sessions (FR-MAT-008) ----------

type RecoverState = { running: boolean; result?: MaterialsRecovered; failed?: string };

// Runs only on the developer's click; the registry's event refreshes the list as materials arrive. Nothing opens.
function useRecover(workspaceId: string): [RecoverState, () => void, () => void] {
    const [state, setState] = useState<RecoverState>({ running: false });
    const runningRef = useRef(false);
    useEffect(() => {
        setState({ running: false });
    }, [workspaceId]);
    const run = () => {
        if (runningRef.current || !workspaceId) {
            return;
        }
        runningRef.current = true;
        setState({ running: true });
        fireAndForget(async () => {
            try {
                const result = await TabRpcClient.wshRpcCall(
                    MaterialsRecoverCommand,
                    { workspaceid: workspaceId },
                    { route: MaterialsRoute, timeout: MaterialsRecoverTimeoutMs }
                );
                setState({ running: false, result: result as MaterialsRecovered });
            } catch (e) {
                setState({ running: false, failed: String(e?.message ?? e) });
            } finally {
                runningRef.current = false;
            }
        });
    };
    return [state, run, () => setState({ running: false })];
}

function RecoverStatus({ state, onDismiss }: { state: RecoverState; onDismiss: () => void }) {
    const t = useT();
    const tc = useTCount();
    if (!state.running && state.result == null && state.failed == null) {
        return null;
    }
    let text: string;
    if (state.running) {
        text = t("library.materials.recover.running");
    } else if (state.failed != null) {
        text = t("library.materials.recover.failed");
    } else {
        text = recoveredParts(state.result)
            .map((p) => (p.count != null ? tc(p.key, p.count) : t(p.key)))
            .join(", ");
    }
    return (
        <div
            className="mt-lib-mat-recover"
            role="status"
            data-tip={state.failed ?? undefined}
            data-testid="library-materials-recover-status"
            data-state={state.running ? "running" : state.failed != null ? "failed" : "done"}
        >
            {state.running ? <DominoLoader /> : null}
            <span className="min-w-0 flex-1">{text}</span>
            {!state.running ? (
                <button type="button" className="mt-lib-link" onClick={onDismiss}>
                    {t("library.materials.recover.dismiss")}
                </button>
            ) : null}
        </div>
    );
}

function showSectionMenu(e: React.MouseEvent, running: boolean, onRecover: () => void) {
    const items: ContextMenuItem[] = [
        { label: tNow("library.materials.recover.button"), enabled: !running, click: onRecover },
    ];
    ContextMenuModel.getInstance().showContextMenu(items, e);
}

// ---------- Rows ----------

function RenameField({ m, onDone }: { m: Material; onDone: () => void }) {
    const t = useT();
    const [value, setValue] = useState(m.title ?? "");
    const ref = useRef<HTMLInputElement>(null);
    useEffect(() => {
        ref.current?.focus();
        ref.current?.select();
    }, []);
    const original = m.originalname || m.autotitle || "";
    return (
        <span className="min-w-0 flex-1" data-lib-escape="local">
            <input
                ref={ref}
                className="mt-lib-mat-rename"
                value={value}
                aria-label={t("library.materials.renameLabel")}
                data-tip={
                    original
                        ? t("library.materials.renameHintWas", { name: original })
                        : t("library.materials.renameHint")
                }
                data-testid="library-material-rename"
                onChange={(e) => setValue(e.target.value)}
                onClick={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === "Escape") {
                        e.preventDefault();
                        onDone();
                        return;
                    }
                    if (e.key === "Enter") {
                        e.preventDefault();
                        const next = renamedTitle(value);
                        onDone();
                        if (next !== (m.title ?? "")) {
                            fireAndForget(() => renameMaterial(m, next));
                        }
                    }
                }}
                onBlur={onDone}
            />
        </span>
    );
}

// The view a material is open in, named as the sidebar names it, told to the registry as its last place.
function useLivePlace(m: Material, tabId: string): { workspace: string; view: string } {
    const workspace = useAtomValue(atoms.workspace);
    const [tab] = useWaveObjectValue<Tab>(WOS.makeORef("tab", tabId));
    const identity = useTabIdentity(tabId, tab?.name ?? "");
    const view = identity.name ?? "";
    const wsId = workspace?.oid ?? "";
    const wsName = workspace?.name ?? "";
    useEffect(() => {
        if (!tab || !view || !wsId) {
            return;
        }
        recordPlace(m, { workspaceid: wsId, workspace: wsName, tabid: tabId, view });
    }, [m, tab, tabId, view, wsId, wsName]);
    return { workspace: wsName, view };
}

// "Open in 'Cadrage'" (AC8): the view's name as the sidebar shows it.
function OpenInPill({ m, tabId }: { m: Material; tabId: string }) {
    const t = useT();
    const place = useLivePlace(m, tabId);
    const name = place.view || t("library.panels.thisView");
    return (
        <Tag tone="success" data-testid="library-material-open-in">
            {t("library.materials.openIn", { view: name })}
        </Tag>
    );
}

// The side column of the viewer (the seam's MaterialInfo) with where the material lives now: while a panel of the workspace
// shows it, the view it is open in, named as the sidebar names it (#1546).
function MaterialInfoHost({ m, known, open }: { m: Material; known: KeywordCount[]; open: ShownPanel }) {
    const workspaceId = useAtomValue(atoms.workspaceId);
    if (open != null) {
        return <LiveMaterialInfo m={m} known={known} tabId={open.tabId} workspaceId={workspaceId} />;
    }
    return <MaterialInfo material={m} known={known} currentWorkspaceId={workspaceId} />;
}

function LiveMaterialInfo({
    m,
    known,
    tabId,
    workspaceId,
}: {
    m: Material;
    known: KeywordCount[];
    tabId: string;
    workspaceId: string;
}) {
    const t = useT();
    const live = useLivePlace(m, tabId);
    return (
        <MaterialInfo
            material={m}
            known={known}
            currentWorkspaceId={workspaceId}
            live={{ workspace: live.workspace, view: live.view || t("library.panels.thisView") }}
        />
    );
}

// What a row says under its title: the kind in its colour, then where it comes from and when.
function MaterialFacts({ m, timeOnly }: { m: Material; timeOnly: boolean }) {
    const t = useT();
    const tc = useTCount();
    const locale = useLocale();
    const version = materialVersion(m);
    const files = materialLinkedFiles(m);
    const originKey = materialOriginKey(m);
    const at = materialAt(m);
    const time = when(at, timeOnly ? "clock" : "moment", { locale });
    const who = originKey ? t(`library.materials.origin.${originKey}`, { agent: m.agent ?? "" }) : (m.agent ?? "");
    const parts: React.ReactNode[] = [
        <span key="kind" className={cn("mt-kind", `is-${m.kind}`)}>
            {t(`library.materials.kind.${m.kind}`)}
        </span>,
        version > 1 ? t("library.materials.version", { n: version }) : null,
        m.kind === "video" || m.kind === "document" ? materialSizeText(m.size, locale) : null,
        who || null,
        m.ticket ? (
            <span key="tk" className="mt-lib-tk">
                #{m.ticket}
            </span>
        ) : null,
        at ? time : null,
        files > 0 ? tc("library.materials.linkedFiles", files) : null,
    ].filter((p) => p != null && p !== "");
    return (
        <>
            {parts.map((p, i) => (
                <span key={i}>
                    {i > 0 ? " · " : ""}
                    {p}
                </span>
            ))}
        </>
    );
}

// The title as rows and the viewer show it: an address without a readable segment reads "Link · claude.ai".
function shownTitle(t: TFunction, m: Material): string {
    const title = materialDisplayTitle(m) || linkHost(m.link) || m.id;
    if (!materialTitleIsHost(m)) {
        return title;
    }
    return `${t(`library.materials.kind.${m.kind}`)} · ${title}`;
}

// A row's small visual: the capture or the picture when there is one, else the kind's icon.
function RowThumb({ m }: { m: Material }) {
    const visual = materialVisual(m);
    const [failed, setFailed] = useState(false);
    const src = visual.path
        ? logoUrl(getWebServerEndpoint(), visual.path) + (visual.version ? `&v=${visual.version}` : "")
        : "";
    useEffect(() => {
        setFailed(false);
    }, [src]);
    const Icon = kindIconOf(m.kind);
    return (
        <span className="mt-row-thumb" aria-hidden>
            {src && !failed ? (
                <img
                    className="mt-row-img"
                    src={src}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    draggable={false}
                    data-testid="library-material-image"
                    data-kind={m.kind}
                    onError={() => setFailed(true)}
                />
            ) : (
                <Icon aria-hidden />
            )}
        </span>
    );
}

// The project a material was produced in, when the list mixes several (All projects).
function ProjectChip({ name, className }: { name: string; className?: string }) {
    const t = useT();
    return (
        <span
            className={cn("mt-lib-card-proj", className)}
            data-tip={t("library.materials.projectChip", { name })}
            data-testid="library-material-project"
        >
            {name}
        </span>
    );
}

function MaterialRow({
    m,
    timeOnly,
    selected,
    renaming,
    open,
    handlers,
    onSelect,
    onRenameDone,
    projectLabel,
    searched,
}: {
    m: Material;
    timeOnly: boolean;
    selected: boolean;
    renaming: boolean;
    open: ShownPanel;
    handlers: RowHandlers;
    onSelect: () => void;
    onRenameDone: () => void;
    projectLabel?: string;
    // The words searched and where this row matched them (FR-MAT-018): the title marks them, one line says where.
    searched?: { words: string[]; hit: SearchHit };
}) {
    const t = useT();
    const locale = useLocale();
    const plan = materialOpenPlan(m);
    const title = shownTitle(t, m);
    const hit = searched?.hit;
    return (
        <div
            role="option"
            tabIndex={selected ? 0 : -1}
            aria-selected={selected}
            className={cn("mt-row", selected && "is-sel mt-selected-action", hit != null && "has-hit")}
            data-tip={m.link || m.copypath || m.original || m.title}
            data-testid="library-material"
            data-material-id={m.id}
            data-kind={m.kind}
            onClick={onSelect}
            onDoubleClick={(e) => {
                if ((e.target as HTMLElement).closest?.(".mt-lib-mat-title")) {
                    handlers.onRename(m);
                    return;
                }
                if ((e.target as HTMLElement).closest?.("button, [data-lib-escape]")) {
                    return;
                }
                if (plan != null || open != null) {
                    handlers.onOpen(m, plan);
                }
            }}
            onContextMenu={(e) => {
                onSelect();
                showMaterialMenu(e, m, handlers, locale);
            }}
        >
            <RowThumb m={m} />
            <span className="mt-row-main">
                <span className="mt-row-title">
                    {open != null ? <StateMark kind="ready" /> : null}
                    {renaming ? (
                        <RenameField m={m} onDone={onRenameDone} />
                    ) : (
                        <b className="mt-lib-mat-title">
                            {searched != null ? (
                                <Marked text={title} ranges={markRanges(title, searched.words)} />
                            ) : (
                                title
                            )}
                        </b>
                    )}
                    {m.pinned ? (
                        <Pin
                            className="mt-lib-mat-pin"
                            data-tip={t("library.materials.pinned")}
                            aria-label={t("library.materials.pinned")}
                        />
                    ) : null}
                </span>
                <span className="mt-row-sub">
                    <MaterialFacts m={m} timeOnly={timeOnly} />
                </span>
                {hit != null ? <HitLine hit={hit} /> : null}
            </span>
            <span className="mt-row-end">
                {projectLabel != null ? <ProjectChip name={projectLabel} /> : null}
                {open ? (
                    <OpenInPill m={m} tabId={open.tabId} />
                ) : (
                    <MaterialFormTag m={m} testId="library-material-form" />
                )}
                {!renaming ? (
                    <MoltenButton
                        type="button"
                        variant="icon"
                        size="sm"
                        data-tip={t("library.materials.actions")}
                        aria-label={t("library.materials.actions")}
                        tabIndex={selected ? 0 : -1}
                        data-testid="library-material-more"
                        onClick={(e) => {
                            e.stopPropagation();
                            onSelect();
                            showMaterialMenu(e, m, handlers, locale);
                        }}
                    >
                        <Ellipsis aria-hidden />
                    </MoltenButton>
                ) : null}
            </span>
        </div>
    );
}

// Open in a view asks where, like Panels (AC7): the view the developer is in, or a new one; a pinned view says first
// that the panel will change it (FR-SHELL-094).
function WhereAsk({ m, plan, onCancel }: { m: Material; plan: MaterialOpen; onCancel: () => void }) {
    const t = useT();
    const tabId = useAtomValue(atoms.staticTabId);
    const workspace = useAtomValue(atoms.workspace);
    const [tab] = useWaveObjectValue<Tab>(WOS.makeORef("tab", tabId));
    const identity = useTabIdentity(tabId, tab?.name ?? "");
    const viewState = useAtomValue(ViewPins.getInstance().stateAtom(tabId));
    const viewName = identity.name || t("library.panels.thisView");
    const askKey = libraryAddAsk(viewState, isProjectTab(tab));
    const firstRef = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        firstRef.current?.focus();
    }, []);
    return (
        <InlineConfirm
            role="group"
            label={t("library.materials.where")}
            className="mt-lib-mat-ask gap-1.5"
            actionsAlign="start"
            data-lib-escape="local"
            data-testid="library-material-ask"
            onEscape={onCancel}
            actions={
                <>
                    <button
                        ref={firstRef}
                        type="button"
                        className="mt-lib-btn"
                        data-testid="library-material-ask-here"
                        onClick={() => {
                            recordPlace(m, {
                                workspaceid: workspace?.oid,
                                workspace: workspace?.name,
                                tabid: tabId,
                                view: identity.name,
                            });
                            fireAndForget(() => openHere(plan));
                        }}
                    >
                        {t("library.materials.inView", { view: viewName })}
                    </button>
                    <button
                        type="button"
                        className="mt-lib-btn"
                        data-testid="library-material-ask-newview"
                        onClick={() => openInNewView(plan)}
                    >
                        {t("library.panels.inNewView")}
                    </button>
                    <button type="button" className="mt-lib-link" onClick={onCancel}>
                        {t("common.cancel")}
                    </button>
                </>
            }
        >
            <div className="text-11 text-secondary">
                {askKey ? t(askKey, { view: viewName }) : t("library.materials.where")}
            </div>
        </InlineConfirm>
    );
}

function DeleteAsk({ m, onCancel, onConfirm }: { m: Material; onCancel: () => void; onConfirm: () => void }) {
    const t = useT();
    const ref = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        ref.current?.focus();
    }, []);
    return (
        <InlineConfirm
            label={t("library.materials.deleteTitle", { title: m.title })}
            className="mt-lib-mat-ask gap-1.5"
            actionsAlign="start"
            data-lib-escape="local"
            data-testid="library-material-delete"
            onEscape={onCancel}
            actions={
                <>
                    <button type="button" className="mt-lib-link" onClick={onCancel}>
                        {t("common.cancel")}
                    </button>
                    <MoltenButton
                        ref={ref}
                        type="button"
                        variant="primary"
                        className="rounded-4 px-2.5 py-1"
                        data-testid="library-material-delete-confirm"
                        onClick={onConfirm}
                    >
                        {t("library.materials.deleteCopy")}
                    </MoltenButton>
                </>
            }
        >
            <div className="text-12 text-primary">{t("library.materials.deleteTitle", { title: m.title })}</div>
            <div className="text-11 text-secondary">{t("library.materials.deleteText")}</div>
        </InlineConfirm>
    );
}

// The workspace's project name as the sidebar gives it (the project's declared name, else its folder's name), "" until
// known or without a linked project.
function useWorkspaceProjectName(): string {
    const ws = useAtomValue(atoms.workspace);
    const dir = ws ? readWorkspaceProject(ws).dir : "";
    const [name, setName] = useState("");
    useEffect(() => {
        if (!dir) {
            setName("");
            return;
        }
        let cancelled = false;
        setName(pathBaseName(dir));
        fireAndForget(async () => {
            const facts = await readProjectFacts(dir);
            if (!cancelled && facts?.name) {
                setName(facts.name);
            }
        });
        return () => {
            cancelled = true;
        };
    }, [dir]);
    return name;
}

// Whether the section is wide enough for cards, read from its own width (the library's width varies with the window
// and the sidebar, not only the screen).
function useWideEnough(el: HTMLElement, min: number): boolean {
    const [wide, setWide] = useState(false);
    useLayoutEffect(() => {
        if (el == null) {
            return;
        }
        const measure = () => setWide(el.getBoundingClientRect().width >= min);
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        return () => observer.disconnect();
    }, [el, min]);
    return wide;
}

// ---------- Which project's materials (FR-MAT-002 AC15) ----------

function ScopeChip({
    id,
    selected,
    count,
    onClick,
    children,
}: {
    id: string;
    selected: boolean;
    count?: number;
    onClick: () => void;
    children: React.ReactNode;
}) {
    return (
        <button
            type="button"
            role="radio"
            aria-checked={selected}
            className={cn("mt-lib-scope cursor-pointer", selected && "is-on")}
            data-testid={`library-materials-scope-${id}`}
            onClick={onClick}
        >
            <span className="min-w-0 truncate">{children}</span>
            {count != null ? <span className="mt-lib-scope-n">{count}</span> : null}
        </button>
    );
}

function ScopeBar({
    scope,
    onScope,
    activeLabel,
    activeCount,
    allCount,
    noneCount,
    withNone,
    others,
    children,
}: {
    scope: MaterialsScope;
    onScope: (scope: MaterialsScope) => void;
    activeLabel: string;
    activeCount: number;
    allCount: number;
    noneCount: number;
    withNone: boolean;
    others: ScopeProject[];
    children?: React.ReactNode;
}) {
    const t = useT();
    const [picking, setPicking] = useState(false);
    const pickRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!picking) {
            return;
        }
        const onDown = (e: MouseEvent) => {
            if (!pickRef.current?.contains(e.target as Node)) {
                setPicking(false);
            }
        };
        document.addEventListener("mousedown", onDown);
        return () => document.removeEventListener("mousedown", onDown);
    }, [picking]);
    const chosen = scope.kind === "project" ? others.find((p) => p.key === scope.key) : null;
    return (
        <div className="flex items-center gap-1.5">
            <div
                className="mt-lib-scopes"
                role="radiogroup"
                aria-label={t("library.materials.scope.label")}
                data-testid="library-materials-scope"
                data-scope={scope.kind}
            >
                <ScopeChip
                    id="active"
                    selected={scope.kind === "active"}
                    count={activeCount}
                    onClick={() => onScope({ kind: "active" })}
                >
                    {activeLabel}
                </ScopeChip>
                <div className="relative" ref={pickRef}>
                    <button
                        type="button"
                        role="radio"
                        aria-checked={scope.kind === "project"}
                        aria-haspopup="listbox"
                        aria-expanded={picking}
                        className={cn("mt-lib-scope cursor-pointer", scope.kind === "project" && "is-on")}
                        data-testid="library-materials-scope-other"
                        onClick={() => setPicking((v) => !v)}
                    >
                        <span className="min-w-0 truncate">
                            {chosen ? chosen.name : t("library.materials.scope.other")}
                        </span>
                        {chosen ? <span className="mt-lib-scope-n">{chosen.count}</span> : null}
                        <i className={makeIconClass("chevron-down", true)} aria-hidden />
                    </button>
                    {picking ? (
                        <PopoverSurface
                            portal={false}
                            className="mt-lib-scope-menu"
                            role="listbox"
                            aria-label={t("library.materials.scope.pick")}
                            data-lib-escape="local"
                            data-testid="library-materials-scope-list"
                            onKeyDown={(e) => {
                                if (e.key === "Escape") {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    setPicking(false);
                                }
                            }}
                        >
                            {others.length === 0 ? (
                                <EmptyLine size="sm" pad="md">
                                    {t("library.materials.scope.noOther")}
                                </EmptyLine>
                            ) : (
                                others.map((p) => (
                                    <button
                                        key={p.key}
                                        type="button"
                                        role="option"
                                        aria-selected={scope.kind === "project" && scope.key === p.key}
                                        className="mt-lib-scope-opt cursor-pointer"
                                        data-tip={p.folder}
                                        data-testid="library-materials-scope-option"
                                        data-project={p.key}
                                        onClick={() => {
                                            setPicking(false);
                                            onScope({ kind: "project", key: p.key });
                                        }}
                                    >
                                        <span className="min-w-0 truncate">{p.name}</span>
                                        <span className="mt-lib-scope-n">{p.count}</span>
                                    </button>
                                ))
                            )}
                        </PopoverSurface>
                    ) : null}
                </div>
                <ScopeChip
                    id="all"
                    selected={scope.kind === "all"}
                    count={allCount}
                    onClick={() => onScope({ kind: "all" })}
                >
                    {t("library.materials.scope.all")}
                </ScopeChip>
                {withNone ? (
                    <ScopeChip
                        id="none"
                        selected={scope.kind === "none"}
                        count={noneCount}
                        onClick={() => onScope({ kind: "none" })}
                    >
                        {t("library.materials.scope.none")}
                    </ScopeChip>
                ) : null}
            </div>
            {children}
        </div>
    );
}

export function MaterialsSection({
    view,
    failed,
    searchSlot,
}: {
    view: MaterialsView;
    failed: boolean;
    // Where the search field is drawn: the library's header (the field lives in the section, which holds what it counts).
    searchSlot?: HTMLElement;
}) {
    const t = useT();
    const locale = useLocale();
    const workspaceId = useAtomValue(atoms.workspaceId);
    const panels = useOpenPanels(workspaceId);
    const findOpenPanel = useMemo(() => makeOpenPanelLookup(panels), [panels]);
    const workspaceProjectName = useWorkspaceProjectName();
    const [selected, setSelected] = useState<string>(null);
    const [paneOpen, setPaneOpen] = useState(false);
    // Side by side, Escape closes the viewer (the column keeps the selection and says so); a row, an arrow key or a
    // question that needs the viewer opens it again.
    const [closed, setClosed] = useState(false);
    const [infoOpen, setInfoOpen] = useState(true);
    const [quick, setQuick] = useState(false);
    const [renaming, setRenaming] = useState<string>(null);
    const [asking, setAsking] = useState<{ id: string; plan: MaterialOpen }>(null);
    const [deleting, setDeleting] = useState<string>(null);
    const [recover, runRecover, dismissRecover] = useRecover(workspaceId);
    const listRef = useRef<HTMLDivElement>(null);
    const zoomRef = useRef<ImageZoom>(null);
    const [rootEl, setRootEl] = useState<HTMLDivElement>(null);
    const wide = useWideEnough(rootEl, MaterialsViewerMinWidth);
    // The default is always the workspace's project; the choice lasts while the section stays open.
    const [scopeChoice, setScopeChoice] = useState<MaterialsScope>(ActiveScope);
    const workspace = useAtomValue(atoms.workspace);
    const projectDir = workspace ? readWorkspaceProject(workspace).dir : "";
    const projects = useMaterialsProjects(workspaceId, projectDir);
    const activeKey = view?.project?.key ?? "";
    const others = useMemo(() => otherProjects(projects, undefined, activeKey), [projects, activeKey]);
    const scope = validScope(scopeChoice, others, activeKey);
    const scopedView = useMaterialsScope(workspaceId, projectDir, scope);
    const scopeKey = scope.kind === "project" ? scope.key : "";
    const scoped = useMemo(
        () =>
            scope.kind === "active"
                ? view?.materials
                : materialsInScope(
                      scopedView?.materials,
                      { kind: scope.kind, key: scopeKey } as MaterialsScope,
                      activeKey
                  ),
        [view, scopedView, scope.kind, scopeKey, activeKey]
    );
    const [search, setSearch] = useState<MaterialsSearch>(EmptySearch);
    const [typing, setTyping] = useState(false);
    const searchContext = useMemo(
        () => ({
            agents: searchAgents(scoped),
            kindWord: (kind: string) => t(`library.materials.kind.${kind}`),
        }),
        [scoped, t]
    );
    // The search runs over the materials already held, on this computer: no call (FR-MAT-018 AC8). The groups are made from
    // the whole scope and only then narrowed, so the search moves neither the pinned ones nor the group of no ticket.
    const result = useMemo(() => searchMaterials(scoped, search, typing), [scoped, search, typing]);
    const groups = useMemo(
        () => narrowGroups(groupMaterials(scoped, Date.now(), locale), result),
        [scoped, result, locale]
    );
    const shown = result.matches;
    const order = groups.flatMap((g) => g.items);
    // The first row stands selected until the developer picks another.
    const current = order.find((m) => m.id === selected) ?? order[0] ?? null;
    // Side by side the viewer follows the selection until it is closed; in a narrow section it covers the list once a row
    // is chosen.
    const viewerShown = current != null && (wide ? !closed : paneOpen);
    const known = useMemo(() => knownKeywords(scoped, current?.project), [scoped, current?.project]);
    const hasCurrent = current != null;
    useEffect(() => {
        if (!hasCurrent) {
            setQuick(false);
            setPaneOpen(false);
        }
    }, [hasCurrent]);
    if (failed && view == null) {
        return (
            <div className="mt-lib-empty" data-testid="library-materials-failed">
                <b>{t("library.materials.failedTitle")}</b>
                <span>{t("library.materials.failed")}</span>
            </div>
        );
    }
    if (view == null) {
        return null;
    }
    const noProject = activeKey === MaterialsNoProject;
    const named = materialsProjectName(workspaceProjectName, view.project);
    const projectName = noProject ? t("library.materials.noProject") : named;
    const activeLabel =
        noProject || !projectName
            ? projectName || t("library.materials.thisProjectUnnamed")
            : t("library.materials.thisProject", { name: projectName });
    const projectLabelOf = (m: Material): string =>
        m.project === MaterialsNoProject
            ? t("library.materials.noProject")
            : materialProjectName(m, activeKey, named, projects) || m.project.slice(0, 6);
    const projectLabel = (m: Material): string => (scope.kind === "all" ? projectLabelOf(m) : undefined);
    const scopeEmpty = (scoped?.length ?? 0) === 0;
    // Back to where the keys act: the row when the list is on screen, the section itself when the viewer covers it.
    const focusBack = (id: string) =>
        requestAnimationFrame(() => {
            const row = listRef.current?.querySelector<HTMLElement>(`[data-material-id="${CSS.escape(id)}"]`);
            if (row != null && row.offsetParent != null) {
                row.focus();
                return;
            }
            rootEl?.focus();
        });
    const closeQuick = () => {
        setQuick(false);
        if (current != null) {
            focusBack(current.id);
        }
    };
    const closePane = () => {
        if (wide) {
            setClosed(true);
        } else {
            setPaneOpen(false);
        }
        if (current != null) {
            focusBack(current.id);
        }
    };
    const choose = (id: string) => {
        setSelected(id);
        setClosed(false);
    };
    const resetAsks = () => {
        setAsking(null);
        setDeleting(null);
        setRenaming(null);
    };
    const handlers: RowHandlers = {
        onRename: (m) => {
            setAsking(null);
            setDeleting(null);
            choose(m.id);
            setRenaming(m.id);
            if (!wide) {
                setPaneOpen(true);
            }
        },
        onOpen: (m, plan) => {
            setDeleting(null);
            const open = findOpenPanel(m) as ShownPanel;
            if (open != null && (plan == null || plan.how === materialOpenPlan(m)?.how)) {
                fireAndForget(() => showPanel(workspaceId, open, m.link));
                return;
            }
            if (plan == null || openOutsideView(plan)) {
                return;
            }
            choose(m.id);
            setAsking({ id: m.id, plan });
            if (!wide) {
                setPaneOpen(true);
            }
        },
        onDelete: (m) => {
            setAsking(null);
            choose(m.id);
            setDeleting(m.id);
            if (!wide) {
                setPaneOpen(true);
            }
        },
    };
    const moveSelection = (dir: 1 | -1) => {
        if (current == null) {
            return;
        }
        const id = neighborId(
            order.map((m) => m.id),
            current.id,
            dir
        );
        if (id === current.id) {
            return;
        }
        choose(id);
        if (!quick) {
            focusBack(id);
        }
    };
    const onRootKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
        const target = e.target as HTMLElement;
        const inner = target.closest?.("[data-lib-escape]");
        const inMain = target === e.currentTarget || target.closest?.(".mt-mat-main") != null;
        const typing =
            renaming != null ||
            !inMain ||
            (inner != null && inner !== e.currentTarget) ||
            target.closest?.("input, textarea, select") != null;
        const action = viewerKeyAction(e, {
            quickLook: quick,
            paneOpen: viewerShown,
            typing,
            activating: target.closest?.("button, a") != null,
            zoomable: viewerShown && !quick && zoomRef.current != null,
        });
        switch (action) {
            case "previous":
            case "quicklook-previous":
                e.preventDefault();
                moveSelection(-1);
                return;
            case "next":
            case "quicklook-next":
                e.preventDefault();
                moveSelection(1);
                return;
            case "quicklook-open":
                if (current != null) {
                    e.preventDefault();
                    setQuick(true);
                }
                return;
            case "quicklook-close":
                e.preventDefault();
                e.stopPropagation();
                closeQuick();
                return;
            case "pane-close":
                e.preventDefault();
                e.stopPropagation();
                closePane();
                return;
            case "zoom-in":
                e.preventDefault();
                zoomRef.current?.step(1);
                return;
            case "zoom-out":
                e.preventDefault();
                zoomRef.current?.step(-1);
                return;
            case "zoom-fit":
                e.preventDefault();
                zoomRef.current?.fit();
                return;
        }
        if (typing || current == null) {
            return;
        }
        if (e.key === "F2") {
            e.preventDefault();
            handlers.onRename(current);
            return;
        }
        if (e.key === "Enter" && target.getAttribute?.("role") === "option") {
            e.preventDefault();
            handlers.onOpen(current, materialOpenPlan(current));
        }
    };
    const asksFor = (m: Material) => (
        <>
            {asking?.id === m.id ? (
                <WhereAsk
                    m={m}
                    plan={asking.plan}
                    onCancel={() => {
                        setAsking(null);
                        focusBack(m.id);
                    }}
                />
            ) : null}
            {deleting === m.id ? (
                <DeleteAsk
                    m={m}
                    onCancel={() => {
                        setDeleting(null);
                        focusBack(m.id);
                    }}
                    onConfirm={() => {
                        setDeleting(null);
                        fireAndForget(() => deleteCopy(m));
                    }}
                />
            ) : null}
        </>
    );
    const viewerActions = (m: Material): ViewerActions => {
        const folder = materialFolderPath(m);
        return {
            onBack: closePane,
            onPin: () => fireAndForget(() => pinMaterial(m, !m.pinned)),
            onCopyPath: () => fireAndForget(() => copyText(folder, "library.materials.pathCopied")),
            onCopyLink: () => fireAndForget(() => copyText(m.link, "library.materials.linkCopied")),
            onShowInFolder: () => showInFolder(folder),
            onOpen: () => handlers.onOpen(m, materialOpenPlan(m)),
            onMenu: (e) => showMaterialMenu(e, m, handlers, locale),
            onInfoToggle: () => setInfoOpen((v) => !v),
            onRename: () => handlers.onRename(m),
        };
    };
    const onlyActiveEmpty = scopeEmpty && scope.kind === "active";
    const localEscape = quick || viewerShown;
    const searching = searchIsActive(search, typing);
    const searchField =
        searchSlot != null
            ? createPortal(
                  <MaterialsSearchField
                      materials={scoped}
                      search={search}
                      context={searchContext}
                      typing={typing}
                      onTyping={setTyping}
                      onSearch={setSearch}
                  />,
                  searchSlot
              )
            : null;
    return (
        <div
            ref={setRootEl}
            className="mt-mat"
            tabIndex={-1}
            data-testid="library-materials"
            data-project={view.project?.key}
            data-layout={wide ? "split" : "pane"}
            data-pane={paneOpen ? "viewer" : "list"}
            data-scope={scope.kind}
            data-lib-escape={localEscape ? "local" : undefined}
            onKeyDown={onRootKey}
        >
            {searchField}
            <ScopeBar
                scope={scope}
                onScope={(next) => {
                    setScopeChoice(next);
                    setSelected(null);
                    setClosed(false);
                    setPaneOpen(false);
                    setQuick(false);
                    resetAsks();
                }}
                activeLabel={activeLabel}
                activeCount={view.materials?.length ?? 0}
                allCount={projects?.reduce((count, p) => count + (p.count ?? 0), 0) ?? view.materials?.length ?? 0}
                noneCount={projects?.find((p) => p.key === MaterialsNoProject)?.count ?? 0}
                withNone={!noProject}
                others={others}
            >
                {!noProject ? (
                    <button
                        type="button"
                        className="mt-lib-mat-menu cursor-pointer"
                        data-tip={t("library.materials.sectionMenu")}
                        aria-label={t("library.materials.sectionMenu")}
                        data-testid="library-materials-menu"
                        onClick={(e) => showSectionMenu(e, recover.running, runRecover)}
                    >
                        <Ellipsis className="h-3.5 w-3.5" aria-hidden />
                    </button>
                ) : null}
            </ScopeBar>
            <RecoverStatus state={recover} onDismiss={dismissRecover} />
            {searching && shown.length > 0 ? (
                <SearchSummary count={shown.length} parts={searchSummary(search, typing, searchContext.kindWord)} />
            ) : null}
            {shown.length === 0 && searching && !scopeEmpty ? (
                <NoMatch query={searchQuery(search, searchContext.kindWord)} onClear={() => setSearch(EmptySearch)} />
            ) : shown.length === 0 ? (
                <div className="mt-lib-empty" data-testid="library-materials-empty">
                    <b>{t(onlyActiveEmpty ? "library.materials.emptyTitle" : "library.materials.scopeEmptyTitle")}</b>
                    {onlyActiveEmpty ? <span>{t("library.materials.empty")}</span> : null}
                    {scopeEmpty && !onlyActiveEmpty ? <span>{t("library.materials.scopeEmpty")}</span> : null}
                    {onlyActiveEmpty && !noProject ? (
                        <>
                            <span>{t("library.materials.recover.hint")}</span>
                            <MoltenButton
                                type="button"
                                variant="primary"
                                className="mt-2 rounded-4"
                                disabled={recover.running}
                                data-testid="library-materials-recover"
                                onClick={runRecover}
                            >
                                {t("library.materials.recover.button")}
                            </MoltenButton>
                        </>
                    ) : null}
                </div>
            ) : (
                <div className="mt-mat-main">
                    <div
                        ref={listRef}
                        className="mt-mat-list"
                        role="listbox"
                        aria-label={t("library.sections.materials.title")}
                    >
                        {groups.map((g) => (
                            <div
                                key={g.key}
                                role="group"
                                aria-label={g.labelKey ? t(`library.materials.day.${g.labelKey}`) : g.label}
                            >
                                <GroupHeader
                                    form="label"
                                    className="px-2"
                                    title={g.labelKey ? t(`library.materials.day.${g.labelKey}`) : g.label}
                                    count={
                                        result.active
                                            ? t("library.materials.search.countOf", {
                                                  shown: g.items.length,
                                                  total: g.total,
                                              })
                                            : undefined
                                    }
                                />
                                {g.items.map((m) => {
                                    // The viewer carries the questions and the title field of the material it shows.
                                    const inViewer = viewerShown && m.id === current?.id;
                                    return (
                                        <div key={m.id} className="flex flex-col">
                                            <MaterialRow
                                                m={m}
                                                timeOnly={g.timeOnly}
                                                selected={m.id === current?.id}
                                                renaming={renaming === m.id && !inViewer}
                                                open={findOpenPanel(m) as ShownPanel}
                                                handlers={handlers}
                                                projectLabel={projectLabel(m)}
                                                searched={
                                                    result.words.length > 0
                                                        ? { words: result.words, hit: result.hits.get(m.id) }
                                                        : undefined
                                                }
                                                onSelect={() => {
                                                    choose(m.id);
                                                    if (!wide) {
                                                        setPaneOpen(true);
                                                        requestAnimationFrame(() => rootEl?.focus());
                                                    }
                                                }}
                                                onRenameDone={() => {
                                                    setRenaming(null);
                                                    focusBack(m.id);
                                                }}
                                            />
                                            {inViewer ? null : asksFor(m)}
                                        </div>
                                    );
                                })}
                            </div>
                        ))}
                    </div>
                    <div className="mt-mat-view">
                        {viewerShown ? (
                            <MaterialViewer
                                key={current.id}
                                m={current}
                                panelOpen={findOpenPanel(current) != null}
                                title={
                                    renaming === current.id ? (
                                        <RenameField
                                            m={current}
                                            onDone={() => {
                                                setRenaming(null);
                                                focusBack(current.id);
                                            }}
                                        />
                                    ) : (
                                        shownTitle(t, current)
                                    )
                                }
                                barExtra={
                                    projectLabel(current) != null ? <ProjectChip name={projectLabel(current)} /> : null
                                }
                                info={
                                    <MaterialInfoHost
                                        m={current}
                                        known={known}
                                        open={findOpenPanel(current) as ShownPanel}
                                    />
                                }
                                asks={asking?.id === current.id || deleting === current.id ? asksFor(current) : null}
                                infoOpen={infoOpen}
                                pane={!wide}
                                zoomRef={zoomRef}
                                actions={viewerActions(current)}
                            />
                        ) : wide ? (
                            <ViewerClosed />
                        ) : null}
                    </div>
                </div>
            )}
            {quick && current != null ? <QuickLook key={current.id} m={current} onClose={closeQuick} /> : null}
        </div>
    );
}
