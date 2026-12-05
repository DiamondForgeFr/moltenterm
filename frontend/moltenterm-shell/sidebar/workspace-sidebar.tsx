// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The workspace sidebar (FR-SHELL-079, DS-SHELL-123, DS-SHELL-124): each workspace's own column on the left, in place
// of the tab bar, the workspace rail and the status bar. Top to bottom: the window row (sidebar toggle; keep-awake and
// notifications), the top field (FR-SHELL-083, top-field.tsx), the top row (views pinned everywhere, FR-SHELL-080),
// the workspace header (name, project type, its menu on hover), the tiles (pinned tabs), the temporary views (the
// other tabs, New view), the heat in the free space while anything runs (sidebar-heat.tsx), the branch and build line,
// and the bottom bar (library, workspace dots, +).
// Everything the replaced bars offered keeps a home here or in these menus (see the PR of #1183 for the mapping).
// This file lays the column out and holds its state; each part is in a file of its own beside it (sidebar-window-row,
// sidebar-header, sidebar-tiles, sidebar-views, sidebar-top-row, sidebar-pin-page, sidebar-status-line,
// sidebar-workspace-dots, sidebar-footer-buttons, sidebar-gestures, and the workspaces and their menus).

import { atoms, getSettingsKeyAtom, globalStore } from "@/app/store/global";
import { isMacOS } from "@/util/platformutil";
import { cn, fireAndForget } from "@/util/util";
import { atom, useAtomValue } from "jotai";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AgentInfoHost } from "../agent-info/agent-info-host";
import { BossBubbleModel } from "../boss/boss-store";
import { edgeAttributes, edgeLineOn, edgeUnfoldsOn } from "../boss/brokk-edge-model";
import { useBrokkEdge } from "../boss/use-brokk-edge";
import { useBrokkGateProps, useBrokkVisitUp } from "../boss/use-brokk-hub";
import { useRememberWorkspaceInContext } from "../contexts/context-store";
import { ManageContextsHost } from "../contexts/manage-host";
import { ContextRibbonHost } from "../contexts/ribbon-host";
import { collapsedRibbonShown } from "../contexts/ribbon-model";
import { useT } from "../i18n/i18n";
import { LibraryHost } from "../library/library-host";
import { narrowWindowAtom } from "../narrow-window";
import { ReleaseNotesHost } from "../releases/release-notes-host";
import "../tab-bar.css";
import { useScreenPublisher } from "../view360/screen-publisher";
import { View360ExitHost } from "../view360/view360-toggle";
import { colourStops } from "../workspace-colour";
import { workspaceShownName } from "../workspace-default-name";
import { WorkspaceRailHosts } from "../workspace-rail";
import { isSavedWorkspace, WorkspaceRailEntry } from "../workspace-rail-model";
import { SidebarPanelDrop } from "./panel-view-drop";
import { projectZoneProps } from "./panel-view-hit";
import { usePanelDrag } from "./panel-view-zones";
import { AgentsSection } from "./sidebar-agents";
import { sidebarDragAtom } from "./sidebar-drag";
import { LibraryButton, PlusButton } from "./sidebar-footer-buttons";
import type { SwipeRefs } from "./sidebar-gestures";
import {
    PullBadge,
    usePageSlide,
    useRememberLayout,
    useSidebarSwipe,
    useSwipeNeighbours,
    WidthGrip,
} from "./sidebar-gestures";
import { SidebarGhost } from "./sidebar-ghost";
import { WorkspaceHeader } from "./sidebar-header";
import { PinPage } from "./sidebar-pin-page";
import { landSidebar, pruneSnapshots, sidebarAtRest, SnapshotSource, useSidebarCapture } from "./sidebar-snapshot";
import { StatusLine } from "./sidebar-status-line";
import { SidebarModel } from "./sidebar-store";
import { sidebarWorkspaceIds, SwitchIntent, useSwitchArrival } from "./sidebar-switch";
import { TileGrid } from "./sidebar-tiles";
import { TopRow } from "./sidebar-top-row";
import { undoFromKey } from "./sidebar-undo";
import { ActivityHeat, TemporaryViews, useSidebarSections } from "./sidebar-views";
import {
    AppMenuButton,
    Drag,
    PeekWindowRowHeight,
    ToggleButton,
    usePanelArrived,
    useStandIns,
    useWindowButtons,
    WindowRow,
    WindowRowHeight,
} from "./sidebar-window-row";
import { WorkspaceDots } from "./sidebar-workspace-dots";
import { useWorkspaceMenu } from "./sidebar-workspace-menus";
import { useSidebarWorkspaces } from "./sidebar-workspaces";
import "./sidebar.css";
import { TopField } from "./top-field";
import { TopFieldModel } from "./top-field-store";
import { ViewPins } from "./view-pins-store";
import { ViewPopoverHost } from "./view-popover";
import { followSetAside } from "./view-set-aside";
import { PeekInsetPx } from "./window-corner-model";
import { WorkspaceLetterFilter } from "./workspace-letter-filter";
import { currentProjectId, projectLabel, readProjects, type WorkspaceProjectEntry } from "./workspace-projects";

// Loaded on demand: the project page only shows while a project is added or edited, so its code stays out of the JS
// every tab view loads up front (NFR-PERF-003, bundle.initialJsMB).
const ProjectPageView = lazy(() => import("./sidebar-project-page").then((m) => ({ default: m.ProjectPageView })));

// The new-workspace page only shows while a workspace is being created, so it loads on demand too (#2384, kept by #2389).
const CreateWorkspacePage = lazy(() => import("./sidebar-create").then((m) => ({ default: m.CreateWorkspacePage })));

const BrokkVisitScene = lazy(() => import("../boss/brokk-visit-scene").then((m) => ({ default: m.BrokkVisitScene })));

// Above the content where the window needs room of its own. On macOS the frame has no top bar, and with the sidebar
// hidden nothing shows at the top left (#1279): the left edge peeks the sidebar, which brings the buttons and the
// toggle. Off macOS a strip spans the window row's band (the window controls overlay takes its height on the right),
// with the toggle when the sidebar is hidden.
export function SidebarContentStrip() {
    const hidden = useAtomValue(SidebarModel.getInstance().hiddenAtom);
    if (isMacOS()) {
        return <div className="mt-frame-drag" style={Drag} data-testid="frame-drag" />;
    }
    return (
        <div
            className="mt-frame-strip flex shrink-0 items-center gap-1.5 pl-1.5"
            style={{ height: WindowRowHeight, ...Drag }}
            data-testid="sidebar-content-strip"
        >
            {hidden ? <AppMenuButton /> : null}
            {hidden ? <ToggleButton /> : null}
        </div>
    );
}

// The opt-in sidebar tint (FR-SHELL-115, Coulée decision 3): off by default, it tints the sidebar only.
export const SidebarTintSettingKey = "moltenterm:sidebartint";

// What lives once per window with the sidebar: the rail's dialogs and keepers, the library, the release notes, 360
// view's message.
function SidebarHosts({ entries }: { entries: WorkspaceRailEntry[] }) {
    return (
        <>
            <WorkspaceRailHosts entries={entries} />
            <LibraryHost
                entries={entries}
                onApps={() => {
                    SidebarModel.getInstance().closeLibrary();
                    globalStore.set(SidebarModel.getInstance().appsOpenAtom, true);
                }}
            />
            <ReleaseNotesHost />
            <ManageContextsHost entries={entries} />
            <View360ExitHost />
            <ViewPopoverHost />
            <AgentInfoHost />
        </>
    );
}

// The other projects of a workspace with two or more: their views are out of sight, so each shows a zone of its own
// while a panel is dragged, where a view made from it goes (FR-SHELL-080, #2548).
export function OtherProjectZones({ projects, current }: { projects: WorkspaceProjectEntry[]; current: string }) {
    const t = useT();
    const drag = usePanelDrag();
    if (drag == null || projects.length < 2) {
        return null;
    }
    return (
        <div className="flex shrink-0 flex-col" data-testid="sidebar-project-zones">
            {projects
                .filter((p) => p.id !== current)
                .map((project) => {
                    const over = drag.hit?.zone === "project" && drag.hit.projectId === project.id;
                    const caption = t("sidebar.panelView.captionProject", { project: projectLabel(project) });
                    return (
                        <div
                            key={project.id}
                            className={cn("mt-sb-zone mt-sb-pv-project is-target is-panel", over && "is-over")}
                            data-tip={t("sidebar.panelView.zoneLabel")}
                            aria-label={caption}
                            data-testid="sidebar-project-zone"
                            data-cap={caption}
                            {...projectZoneProps(project.id)}
                        >
                            <span className="min-w-0 truncate text-12 text-secondary">{projectLabel(project)}</span>
                        </div>
                    );
                })}
        </div>
    );
}

// A view pinned everywhere forks only once a drag of the sidebar ends (#1272): the drop may move it elsewhere.
const SidebarDraggingAtom = atom((get) => get(sidebarDragAtom) != null);

export function WorkspaceSidebar() {
    const t = useT();
    const model = SidebarModel.getInstance();
    const width = useAtomValue(model.widthAtom);
    const hidden = useAtomValue(model.hiddenAtom);
    const peek = useAtomValue(model.peekAtom);
    const ws = useAtomValue(atoms.workspace);
    const activeTabId = useAtomValue(atoms.staticTabId);
    useScreenPublisher();
    const workspaces = useSidebarWorkspaces();
    const onWorkspaceMenu = useWorkspaceMenu(workspaces);
    const asideRef = useRef<HTMLElement>(null);
    const peekTimerRef = useRef<ReturnType<typeof setTimeout>>(null);
    const split = useAtomValue(model.tabSplitAtom);
    const pinDraft = useAtomValue(ViewPins.getInstance().draftAtom);
    const seedMark = useAtomValue(ViewPins.getInstance().seedMarkAtom);
    useEffect(() => {
        if (seedMark) {
            fireAndForget(() => ViewPins.getInstance().seedDefaultPins());
        }
    }, [seedMark]);
    const projectPage = useAtomValue(model.projectPageAtom);
    const tinted = useAtomValue(getSettingsKeyAtom(SidebarTintSettingKey)) === true;
    const sections = useSidebarSections(split);
    const projects = useMemo(() => readProjects(ws), [ws]);
    const draft = useAtomValue(model.createDraftAtom);
    const libraryOpen = useAtomValue(model.libraryAtom) != null;
    const contentRef = useRef<HTMLDivElement>(null);
    const viewportRef = useRef<HTMLDivElement>(null);
    const ghostPrevRef = useRef<HTMLDivElement>(null);
    const ghostNextRef = useRef<HTMLDivElement>(null);
    const pullLeftRef = useRef<HTMLDivElement>(null);
    const pullRightRef = useRef<HTMLDivElement>(null);
    const shadowLeftRef = useRef<HTMLDivElement>(null);
    const shadowRightRef = useRef<HTMLDivElement>(null);
    const swipeRefs = useMemo<SwipeRefs>(
        () => ({
            aside: asideRef,
            content: contentRef,
            ghostPrev: ghostPrevRef,
            ghostNext: ghostNextRef,
            pullLeft: pullLeftRef,
            pullRight: pullRightRef,
            shadowLeft: shadowLeftRef,
            shadowRight: shadowRightRef,
        }),
        []
    );
    const swipe = useSidebarSwipe(swipeRefs, workspaces);
    const neighbours = useSwipeNeighbours(workspaces, draft != null);
    const onArrive = useCallback(
        (intent: SwitchIntent) => {
            // The side panel the switch slid in may be behind this one: it comes in without a row popping in (#2438).
            landSidebar(viewportRef.current, contentRef.current, intent.workspaceId);
            swipe.arrived(intent);
        },
        [swipe]
    );
    usePageSlide(contentRef, draft != null);
    useSwitchArrival(contentRef, onArrive);
    const restRef = useRef<() => boolean>(null);
    // Asked every 700 ms while the sidebar is not at rest. getAnimations() forces a style update, which costs a
    // main-thread frame whenever an infinite animation runs elsewhere (the library's channels, #1549): it is asked
    // only once every other fact says the sidebar is at rest.
    restRef.current = () => {
        const facts = {
            hidden,
            pageOver: pinDraft != null || projectPage != null || draft != null,
            libraryOpen: globalStore.get(model.libraryAtom) != null,
            swiping: swipe.busy() || swipe.moved.size > 0,
            animating: false,
        };
        if (!sidebarAtRest(facts)) {
            return false;
        }
        return sidebarAtRest({ ...facts, animating: (contentRef.current?.getAnimations?.().length ?? 0) > 0 });
    };
    const snapshotSource = useMemo<SnapshotSource>(
        () => ({
            viewport: () => viewportRef.current,
            rows: () => contentRef.current,
            atRest: () => restRef.current?.() ?? false,
        }),
        []
    );
    useSidebarCapture(ws?.oid, snapshotSource, libraryOpen);
    useRememberLayout(ws?.oid, activeTabId);
    useRememberWorkspaceInContext(ws?.oid, isSavedWorkspace(ws), workspaces.contextId);
    const workspaceIdsKey = workspaces.all.map((w) => w.id).join(" ");
    useEffect(() => {
        if (workspaceIdsKey) {
            pruneSnapshots(workspaceIdsKey.split(" "));
            // The backend's whole list, not the bottom bar's: right after a start the bar may hold the shown
            // workspace alone, and the layouts the others kept across the restart would go (#2407).
            fireAndForget(async () => {
                const recorder = await import("../switch-layout/layout-recorder");
                recorder.pruneLayouts(await sidebarWorkspaceIds());
            });
        }
    }, [workspaceIdsKey]);
    useEffect(() => () => clearTimeout(peekTimerRef.current), []);
    // Crossing the narrow-window threshold closes a floating panel left open, so it never pops up on its own later.
    const narrow = useAtomValue(narrowWindowAtom);
    useEffect(() => model.setPeek(false), [narrow]);
    const panelArrived = usePanelArrived(hidden && peek, asideRef);
    useWindowButtons(hidden, panelArrived);
    const standIns = useStandIns(hidden, panelArrived);
    useEffect(() => {
        // ⌘Z undoes the sidebar's latest change while its toast shows (FR-SHELL-081); a field keeps its own undo.
        const onKey = (e: KeyboardEvent) => {
            if (undoFromKey(e)) {
                e.preventDefault();
                e.stopPropagation();
            }
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, []);
    useEffect(() => ViewPins.getInstance().watchFork(activeTabId, SidebarDraggingAtom), [activeTabId]);
    useEffect(() => {
        ViewPins.getInstance().closePinPage();
    }, [ws?.oid]);
    const closedFinished = (ws?.meta as Record<string, any>)?.["molten:closedfinished"];
    useEffect(() => {
        ViewPins.getInstance().showClosedFinished(closedFinished);
    }, [closedFinished, activeTabId, ws?.activetabid]);
    // A view closed in one click waits aside for its toast (#1656): the view on screen shows it and ends it.
    useEffect(() => followSetAside(activeTabId), [ws, activeTabId]);
    const name = workspaceShownName(ws?.name, t) || t("rail.unsavedWorkspace");
    // Brokk's visit (FR-BOSS-009, #2002): the scene stands at the top of the sidebar and the content below the window
    // row makes room for it. The pointer and the gestures in the sidebar are what the calibration gate reads.
    const brokkUp = useBrokkVisitUp();
    const brokkGate = useBrokkGateProps();
    const [brokkSeen, setBrokkSeen] = useState(false);
    useEffect(() => {
        if (brokkUp) {
            setBrokkSeen(true);
        }
    }, [brokkUp]);
    // Collapsed with Brokk on (FR-BOSS-009, AC44 to AC47, #2070, #2093): out of sight at rest, it peeks out with his face
    // and bounces for a new notification, then hides again; something important keeps it half open.
    const brokkShown = useAtomValue(BossBubbleModel.getInstance().showAtom);
    const edge = useBrokkEdge(asideRef);
    const keepPeek = () => clearTimeout(peekTimerRef.current);
    // The pointer over the strip unfolds the sidebar, but not over the face: it stays under the pointer for the click
    // that opens his group.
    const unfoldFromEdge = (e: React.SyntheticEvent) => {
        if (edge.place !== "edge") {
            return;
        }
        const overFace = (e.target as Element).closest?.("[data-brokk-avatar]") != null;
        if (edgeUnfoldsOn(edge.place, overFace)) {
            keepPeek();
            model.setPeek(true);
        }
    };
    const endPeek = () => {
        // The open top field keeps the peeked sidebar; closing it ends the peek.
        if (!hidden || TopFieldModel.getInstance().isOpen()) {
            return;
        }
        clearTimeout(peekTimerRef.current);
        peekTimerRef.current = setTimeout(() => model.setPeek(false), 280);
    };
    return (
        <>
            {hidden ? (
                <>
                    <div
                        className="mt-sb-edge"
                        data-testid="sidebar-edge"
                        onMouseEnter={() => {
                            keepPeek();
                            model.setPeek(true);
                        }}
                        onClick={() => model.setPeek(true)}
                    />
                    <span className="mt-sb-place-strip mt-sb-edge-line" data-testid="sidebar-edge-line" aria-hidden />
                    {collapsedRibbonShown(hidden, peek, edge.shape) ? (
                        <div className="mt-ribbon-edge" data-testid="sidebar-collapsed-ribbon">
                            <ContextRibbonHost mode="collapsed" entries={workspaces.all} />
                        </div>
                    ) : null}
                </>
            ) : null}
            <aside
                ref={asideRef}
                aria-label={t("sidebar.label", { name })}
                data-testid="workspace-sidebar"
                data-hidden={hidden ? "true" : undefined}
                {...edgeAttributes(edge.shape)}
                data-brokk-visit={brokkUp ? "open" : undefined}
                className={cn(
                    "mt-sb flex h-full shrink-0 flex-col gap-2 select-none",
                    hidden ? "is-hidden" : "pb-[var(--mt-frame-gap)] pl-[var(--mt-frame-gap)]",
                    hidden && peek && "is-peek",
                    tinted && "is-tinted"
                )}
                style={{ width, "--mt-peek-inset": `${PeekInsetPx}px` } as React.CSSProperties}
                onMouseEnter={keepPeek}
                onMouseLeave={endPeek}
                onPointerMove={unfoldFromEdge}
                onClick={unfoldFromEdge}
                onContextMenu={onWorkspaceMenu}
                {...brokkGate}
            >
                <span className="mt-sb-place-strip" data-testid="sidebar-place-strip" aria-hidden />
                {brokkSeen || brokkUp ? (
                    <Suspense fallback={null}>
                        <BrokkVisitScene
                            rowHeight={hidden ? PeekWindowRowHeight : WindowRowHeight}
                            line={edgeLineOn(brokkShown)}
                        />
                    </Suspense>
                ) : null}
                <WindowRow peeked={hidden} standIns={standIns} />
                <div className="mt-brokk-room" data-testid="sidebar-brokk-room">
                    <TopField />
                </div>
                <TopRow instances={sections.everywhere ?? {}} activeTabId={activeTabId} />
                <div ref={viewportRef} className="mt-sb-viewport relative flex min-h-0 flex-1 flex-col overflow-hidden">
                    <div
                        ref={contentRef}
                        className="mt-sb-scroll mt-sb-page flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto"
                    >
                        {pinDraft != null ? (
                            <PinPage draft={pinDraft} workspaces={workspaces} />
                        ) : projectPage != null ? (
                            <Suspense fallback={null}>
                                <ProjectPageView page={projectPage} />
                            </Suspense>
                        ) : draft != null ? (
                            <Suspense fallback={null}>
                                <CreateWorkspacePage draft={draft} />
                            </Suspense>
                        ) : (
                            <>
                                <WorkspaceHeader workspaces={workspaces} />
                                <TileGrid
                                    tileIds={sections.tiles}
                                    activeTabId={activeTabId}
                                    label={t("sidebar.tiles.label", { name })}
                                />
                                <AgentsSection
                                    agents={sections.agents}
                                    activeTabId={activeTabId}
                                    projects={projects}
                                    ws={ws}
                                />
                                <TemporaryViews
                                    ids={sections.temporary}
                                    activeTabId={activeTabId}
                                    asideRef={asideRef}
                                />
                                <OtherProjectZones projects={projects} current={currentProjectId(ws) ?? ""} />
                                <ActivityHeat shown={!hidden || peek} />
                            </>
                        )}
                    </div>
                    {neighbours.prev != null ? (
                        <SidebarGhost
                            workspaceId={neighbours.prev.id}
                            side={-1}
                            ghostRef={ghostPrevRef}
                            accent={colourStops(neighbours.prev.color)[0] ?? ""}
                        />
                    ) : null}
                    {neighbours.next != null ? (
                        <SidebarGhost
                            workspaceId={neighbours.next.id}
                            side={1}
                            ghostRef={ghostNextRef}
                            accent={colourStops(neighbours.next.color)[0] ?? ""}
                        />
                    ) : null}
                    <div ref={shadowLeftRef} className="mt-sb-pull-shadow is-left" aria-hidden />
                    <div ref={shadowRightRef} className="mt-sb-pull-shadow is-right" aria-hidden />
                    <PullBadge side={-1} pullRef={pullLeftRef} />
                    <PullBadge side={1} pullRef={pullRightRef} />
                </div>
                <StatusLine entries={workspaces.all} />
                <div
                    className={cn("flex shrink-0 items-center gap-1.5", !hidden && "border-t border-line pt-1.5")}
                    data-testid="sidebar-bottom-bar"
                    onPointerEnter={() => WorkspaceLetterFilter.getInstance().pointer(true)}
                    onPointerLeave={() => WorkspaceLetterFilter.getInstance().pointer(false)}
                >
                    <LibraryButton />
                    <WorkspaceDots workspaces={workspaces} />
                    <PlusButton workspaces={workspaces} />
                </div>
            </aside>
            {hidden ? null : <WidthGrip width={width} />}
            <SidebarPanelDrop asideRef={asideRef} />
            <SidebarHosts entries={workspaces.all} />
        </>
    );
}
