// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Materials viewer (FR-MAT-019, #3004): the selected material, seen in place, beside the list. A bar (its kind, its
// title, the tools, the one calm way out), the stage of its kind, a foot (the keys, the controls of the kind), and the
// side column in two blocks. Nothing here is orange except the one button of a link the viewer cannot show without the
// network (ViewerOpenAction). The stages are in materials-viewer-stages.tsx, the rules in materials-viewer-model.ts.

import { cn } from "@/util/util";
import {
    ArrowLeft,
    Copy,
    Ellipsis,
    File,
    FileText,
    FileType,
    Film,
    FolderOpen,
    Image,
    Link2,
    Lock,
    PanelRight,
    PanelsTopLeft,
    Pin,
    PinOff,
    X,
} from "lucide-react";
import { ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useLocale, useT } from "../i18n/i18n";
import { BarTool } from "../suite/bar-tool";
import { MoltenButton } from "../suite/button";
import { Tag } from "../suite/labels";
import { SuiteIcon } from "../suite/suite";
import {
    linkHost,
    Material,
    materialFolderPath,
    materialForm,
    MaterialKindDocument,
    MaterialKindImage,
    MaterialKindLink,
    MaterialKindPage,
    MaterialKindPdf,
    MaterialKindText,
    MaterialKindVideo,
    materialSizeText,
    materialVersion,
} from "./materials-model";
import { useLocalText } from "./materials-viewer-hooks";
import {
    materialShownName,
    MaterialsViewerInfoMinWidth,
    pathBase,
    readInPlace,
    viewerIsPage,
    ViewerOpenAction,
    viewerOpenAction,
    viewerPlan,
} from "./materials-viewer-model";
import { MaterialInfoToggle, materialPages } from "./materials-viewer-seam";
import { ImageZoom, useImageZoom, ViewerFootControls, ViewerStage } from "./materials-viewer-stages";
import { MaterialFormTag } from "./materials-viewer-tags";
import "./materials-viewer.css";

const KindIcons: Record<string, SuiteIcon> = {
    [MaterialKindPage]: FileText,
    [MaterialKindLink]: Link2,
    [MaterialKindPdf]: FileType,
    [MaterialKindImage]: Image,
    [MaterialKindVideo]: Film,
    [MaterialKindText]: FileText,
    [MaterialKindDocument]: File,
};

export function kindIconOf(kind: string): SuiteIcon {
    return KindIcons[kind] ?? File;
}

const OpenLabelKeys: Record<ViewerOpenAction["key"], string> = {
    showIt: "library.materials.showIt",
    openInPanel: "library.materials.viewer.openInPanel",
    showInPanel: "library.materials.viewer.showInPanel",
    openFile: "library.materials.viewer.openFile",
};

export type ViewerActions = {
    onBack: () => void;
    onPin: () => void;
    onCopyPath: () => void;
    onCopyLink: () => void;
    onShowInFolder: () => void;
    onOpen: () => void;
    onMenu: (e: React.MouseEvent) => void;
    onInfoToggle: () => void;
    onRename: () => void;
};

export type MaterialViewerProps = {
    m: Material;
    // A panel of the workspace shows it already: the one way out says "Show it".
    panelOpen: boolean;
    // The title, or the field that renames it.
    title: ReactNode;
    // What the bar says after the title: the project, in a scope that holds several.
    barExtra?: ReactNode;
    // The questions open for it (where to open, delete).
    asks: ReactNode;
    // The side column (MaterialInfo of the seam), built by the section: it needs the app's state (the workspace, the view
    // the material is open in). The viewer places it, beside the stage or in its place, and folds it with the (i) button.
    info: ReactNode;
    infoOpen: boolean;
    // The viewer is the only pane of a narrow section: the bar offers the way back to the list.
    pane: boolean;
    // The section drives the zoom of a picture with the keys: the viewer hands it the zoom while it shows one.
    zoomRef: React.RefObject<ImageZoom>;
    actions: ViewerActions;
};

// ---------- The state of a stage ----------

export function useStageState(m: Material) {
    const plan = useMemo(() => viewerPlan(m), [m]);
    const zoom = useImageZoom();
    const [page, setPage] = useState(1);
    const [mdMode, setMdMode] = useState<"rendered" | "source">("rendered");
    const text = useLocalText(plan.kind === "markdown" || plan.kind === "data" ? plan.path : "");
    return { plan, zoom, page, setPage, mdMode, setMdMode, text };
}

// ---------- The viewer ----------

function useBodyWidth(el: HTMLElement): number {
    const [width, setWidth] = useState(0);
    useEffect(() => {
        if (el == null) {
            return;
        }
        const measure = () => setWidth(el.getBoundingClientRect().width);
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        return () => observer.disconnect();
    }, [el]);
    return width;
}

function parentName(path: string): string {
    return pathBase(path.replace(/[\\/][^\\/]*$/, ""));
}

export function MaterialViewer(props: MaterialViewerProps) {
    const { m, panelOpen, title, barExtra, asks, info, infoOpen, pane, zoomRef, actions } = props;
    const t = useT();
    const locale = useLocale();
    const stage = useStageState(m);
    const { plan } = stage;
    const { zoom } = stage;
    const isImage = plan.kind === "image";
    useEffect(() => {
        zoomRef.current = isImage ? zoom : null;
        return () => {
            zoomRef.current = null;
        };
    });
    const [rootEl, setRootEl] = useState<HTMLElement>(null);
    const width = useBodyWidth(rootEl);
    // Too narrow for the side column beside the stage, the column takes the stage's place when the developer asks for it.
    const [over, setOver] = useState(false);
    const folder = materialFolderPath(m);
    const openAction = viewerOpenAction(m, plan, panelOpen);
    const openLabel = openAction ? t(OpenLabelKeys[openAction.key]) : "";
    const room = width >= MaterialsViewerInfoMinWidth;
    const side = infoOpen && room;
    const instead = over && !room && width > 0;
    const infoShown = room ? infoOpen : over;
    const KindIcon = kindIconOf(m.kind);
    const inStage = plan.kind === "link" || plan.kind === "file";
    const stageActions = (
        <>
            {openAction ? (
                <MoltenButton
                    type="button"
                    variant={openAction.primary ? "primary" : "secondary"}
                    size="sm"
                    data-testid="library-viewer-open"
                    onClick={actions.onOpen}
                >
                    {openLabel}
                </MoltenButton>
            ) : null}
            {folder ? (
                <MoltenButton type="button" variant="secondary" size="sm" onClick={actions.onShowInFolder}>
                    {t("library.materials.menu.showInFolder")}
                </MoltenButton>
            ) : null}
            {m.link ? (
                <MoltenButton type="button" variant="secondary" size="sm" onClick={actions.onCopyLink}>
                    {t("library.materials.menu.copyLink")}
                </MoltenButton>
            ) : null}
        </>
    );
    const shown = materialShownName(m);
    const size = materialSizeText(m.size, locale);
    const fileFact = plan.kind === "page" ? (size ? `${shown} · ${size}` : shown) : "";
    return (
        <section
            ref={setRootEl}
            className="mt-vw"
            aria-label={t("library.materials.viewer.label")}
            data-testid="library-material-viewer"
            data-material-id={m.id}
            data-kind={plan.kind}
            data-info={side ? "side" : instead ? "instead" : "none"}
        >
            <div className="mt-vw-bar">
                {pane ? (
                    <BarTool
                        icon={ArrowLeft}
                        label={t("library.materials.viewer.back")}
                        testId="library-viewer-back"
                        onClick={actions.onBack}
                    />
                ) : null}
                <span className={cn("mt-kind", `is-${m.kind}`)} data-testid="library-material-kind">
                    <KindIcon aria-hidden />
                    {t(`library.materials.kind.${m.kind}`)}
                </span>
                <span
                    className="mt-vw-title"
                    data-testid="library-viewer-title"
                    onDoubleClick={() => actions.onRename()}
                >
                    {title}
                </span>
                {viewerIsPage(plan) ? (
                    <Tag
                        icon={Lock}
                        data-tip={t("library.materials.viewer.noNetworkTip")}
                        data-testid="library-viewer-nonet"
                    >
                        {t("library.materials.viewer.noNetwork")}
                    </Tag>
                ) : materialForm(m).warn ? (
                    <MaterialFormTag m={m} testId="library-viewer-form" />
                ) : null}
                {barExtra}
                <span className="mt-vw-sp" />
                <BarTool
                    icon={m.pinned ? PinOff : Pin}
                    pressed={!!m.pinned}
                    label={t(m.pinned ? "library.materials.menu.unpin" : "library.materials.menu.pin")}
                    testId="library-viewer-pin"
                    onClick={actions.onPin}
                />
                {folder ? (
                    <BarTool
                        icon={Copy}
                        label={t("library.materials.viewer.copyPath")}
                        testId="library-viewer-copy-path"
                        onClick={actions.onCopyPath}
                    />
                ) : null}
                {folder ? (
                    <BarTool
                        icon={FolderOpen}
                        label={t("library.materials.menu.showInFolder")}
                        testId="library-viewer-folder"
                        onClick={actions.onShowInFolder}
                    />
                ) : null}
                <MaterialInfoToggle
                    open={infoShown}
                    onToggle={() => (room ? actions.onInfoToggle() : setOver((v) => !v))}
                />
                <BarTool
                    icon={Ellipsis}
                    label={t("library.materials.actions")}
                    testId="library-material-more"
                    onClick={actions.onMenu}
                />
                {openAction && !inStage ? (
                    <MoltenButton
                        type="button"
                        variant={openAction.primary ? "primary" : "secondary"}
                        size="sm"
                        className="mt-vw-open"
                        data-testid="library-viewer-open"
                        onClick={actions.onOpen}
                    >
                        <PanelsTopLeft aria-hidden />
                        {openLabel}
                    </MoltenButton>
                ) : null}
            </div>
            {asks}
            <div className="mt-vw-body">
                {instead ? null : (
                    <div className="mt-vw-main">
                        <div className={cn("mt-vw-stage", `is-${plan.kind}`)}>
                            <ViewerStage
                                plan={plan}
                                name={shown || m.title}
                                address={m.link ?? ""}
                                host={linkHost(m.link ?? "").replace(/^www\./, "")}
                                version={materialVersion(m)}
                                text={stage.text}
                                zoom={stage.zoom}
                                page={stage.page}
                                mdMode={stage.mdMode}
                                actions={stageActions}
                            />
                        </div>
                        <div className="mt-vw-foot">
                            <kbd>↑</kbd>
                            <kbd>↓</kbd>
                            <span>{t("library.materials.viewer.keys.browse")}</span>
                            <kbd className="is-word">{t("library.materials.viewer.keys.space")}</kbd>
                            <span>{t("library.materials.viewer.keys.quickLook")}</span>
                            <span className="mt-vw-sp" />
                            <ViewerFootControls
                                plan={plan}
                                text={stage.text}
                                zoom={stage.zoom}
                                page={stage.page}
                                pages={materialPages(m)}
                                mdMode={stage.mdMode}
                                onPage={stage.setPage}
                                onMdMode={stage.setMdMode}
                                where={readInPlace(m) && plan.path ? parentName(plan.path) : ""}
                            />
                            {fileFact ? <span className="mt-vw-foot-fact">{fileFact}</span> : null}
                        </div>
                    </div>
                )}
                {side || instead ? <div className="mt-vw-info">{info}</div> : null}
            </div>
        </section>
    );
}

// The column of a viewer that Escape closed, side by side: the selection stays in the list, and an arrow key or a row
// opens the viewer again.
export function ViewerClosed() {
    const t = useT();
    return (
        <div className="mt-vw-closed" data-testid="library-viewer-closed">
            <span className="mt-vw-note">
                <PanelRight aria-hidden />
                {t("library.materials.viewer.closed")}
            </span>
        </div>
    );
}

// ---------- The quick look ----------

export type QuickLookProps = {
    m: Material;
    onClose: () => void;
};

// The material large over the library (Space), with ← and → to the next one and Space or Escape to close: the keys are the
// section's (viewerKeyAction), the overlay only draws.
export function QuickLook({ m, onClose }: QuickLookProps) {
    const t = useT();
    const stage = useStageState(m);
    const KindIcon = kindIconOf(m.kind);
    const shown = materialShownName(m);
    const cardRef = useRef<HTMLDivElement>(null);
    // The section's keys (arrows, Space, Escape) are read where the focus is: the card takes it.
    useEffect(() => {
        cardRef.current?.focus();
    }, []);
    return (
        <div className="mt-ql" data-testid="library-quicklook" data-material-id={m.id}>
            <div className="mt-ql-scrim" aria-hidden onClick={onClose} />
            <div
                ref={cardRef}
                className="mt-ql-card"
                role="dialog"
                tabIndex={-1}
                aria-label={t("library.materials.viewer.quick.label")}
                data-kind={stage.plan.kind}
            >
                <div className="mt-ql-head">
                    <KindIcon aria-hidden />
                    <span className="mt-ql-title">{m.title || shown}</span>
                    <span className="mt-vw-sp" />
                    <span className="mt-ql-hint">
                        <kbd>←</kbd> <kbd>→</kbd> {t("library.materials.viewer.quick.next")}
                        <kbd className="is-word">{t("library.materials.viewer.keys.space")}</kbd>
                        {t("library.materials.viewer.quick.close")}
                    </span>
                    <BarTool
                        icon={X}
                        label={t("library.materials.viewer.quick.closeLabel")}
                        testId="library-quicklook-close"
                        onClick={onClose}
                    />
                </div>
                <div className={cn("mt-vw-stage", `is-${stage.plan.kind}`)}>
                    <ViewerStage
                        plan={stage.plan}
                        name={shown || m.title}
                        address={m.link ?? ""}
                        host={linkHost(m.link ?? "").replace(/^www\./, "")}
                        version={materialVersion(m)}
                        text={stage.text}
                        zoom={stage.zoom}
                        page={stage.page}
                        mdMode={stage.mdMode}
                        actions={null}
                    />
                </div>
            </div>
        </div>
    );
}
