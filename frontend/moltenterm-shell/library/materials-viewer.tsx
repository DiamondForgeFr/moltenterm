// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Materials viewer (FR-MAT-019, #3004): the selected material, seen in place, beside the list. A bar (its kind, its
// title, the tools, the one calm way out), the stage of its kind, a foot (the keys, the controls of the kind), and the
// side column in two blocks. Nothing here is orange except the one button of a link the viewer cannot show without the
// network (ViewerOpenAction). The stages are in materials-viewer-stages.tsx, the rules in materials-viewer-model.ts.

import { cn } from "@/util/util";
import {
    ArrowLeft,
    Box,
    Cloud,
    Copy,
    Ellipsis,
    File,
    FileText,
    FileType,
    Film,
    FolderOpen,
    Image,
    Info,
    Link2,
    Lock,
    PanelRight,
    PanelsTopLeft,
    Pin,
    PinOff,
    Search,
    X,
} from "lucide-react";
import { ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { TFunction, useLocale, useT, useTCount } from "../i18n/i18n";
import { BarTool } from "../suite/bar-tool";
import { MoltenButton } from "../suite/button";
import { Callout, Tag } from "../suite/labels";
import { BlockRows, SectionBlock, SuiteIcon } from "../suite/suite";
import { when } from "../time-format";
import {
    linkHost,
    Material,
    materialAt,
    materialFolderPath,
    materialForm,
    MaterialKindDocument,
    MaterialKindImage,
    MaterialKindLink,
    MaterialKindPage,
    MaterialKindPdf,
    MaterialKindText,
    MaterialKindVideo,
    materialOriginKey,
    materialSizeText,
    materialVersion,
} from "./materials-model";
import { useLocalText } from "./materials-viewer-hooks";
import {
    EmptyFindFacts,
    materialShownName,
    MaterialsViewerInfoMinWidth,
    pathBase,
    readInPlace,
    ticketTitleFromFolder,
    viewerIsPage,
    ViewerOpenAction,
    viewerOpenAction,
    viewerPlan,
} from "./materials-viewer-model";
import { useMaterialFindFacts } from "./materials-viewer-seam";
import { ImageZoom, useImageZoom, ViewerFootControls, ViewerStage } from "./materials-viewer-stages";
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

// The form of a material as a tag ("Copy", "Not copied · 38 KB"): a warning tint when no copy is kept.
export function MaterialFormTag({ m, testId }: { m: Material; testId?: string }) {
    const t = useT();
    const locale = useLocale();
    const form = materialForm(m);
    const word = t(`library.materials.form.${form.key}`);
    const size = form.warn && m.size ? materialSizeText(m.size, locale) : "";
    return (
        <Tag
            tone={form.warn ? "warning" : "neutral"}
            icon={form.key === "linkCopy" ? Cloud : undefined}
            data-testid={testId}
        >
            {size ? `${word} · ${size}` : word}
        </Tag>
    );
}

export type MaterialViewerProps = {
    m: Material;
    // A panel of the workspace shows it already: the one way out says "Show it".
    panelOpen: boolean;
    // The title, or the field that renames it.
    title: ReactNode;
    // Where it lives, as the section draws it (live: it follows the view it is open in).
    place: ReactNode;
    // The project it was produced in.
    projectName: string;
    // The questions open for it (where to open, delete).
    asks: ReactNode;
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

// ---------- The side column ----------

function Fact({ label, children, sub, id }: { label: string; children: ReactNode; sub?: ReactNode; id?: string }) {
    return (
        <div className="mt-vw-fact" data-testid={id ? `library-viewer-fact-${id}` : undefined}>
            <span className="mt-vw-fact-label">{label}</span>
            <span className="mt-vw-fact-value">
                {children}
                {sub ? <span className="mt-vw-fact-sub">{sub}</span> : null}
            </span>
        </div>
    );
}

function originText(t: TFunction, m: Material): string {
    const key = materialOriginKey(m);
    return key ? t(`library.materials.origin.${key}`, { agent: m.agent ?? "" }) : "";
}

function FindBlock({ m }: { m: Material }) {
    const t = useT();
    const tc = useTCount();
    const facts = useMaterialFindFacts(m) ?? EmptyFindFacts;
    const ticketTitle = m.ticket ? ticketTitleFromFolder(m.workfolder ?? "", m.ticket) : "";
    const original = m.originalname && m.originalname !== m.title ? m.originalname : "";
    const rows: ReactNode[] = [];
    if (m.ticket) {
        rows.push(
            <Fact
                key="ticket"
                id="ticket"
                label={t("library.materials.viewer.find.ticket")}
                sub={ticketTitle ? t("library.materials.viewer.find.ticketFrom") : null}
            >
                <span className="mt-vw-tk">#{m.ticket}</span>
                {ticketTitle ? ` ${ticketTitle}` : ""}
            </Fact>
        );
    }
    if (facts.about) {
        rows.push(
            <Fact
                key="about"
                id="about"
                label={t("library.materials.viewer.find.about")}
                sub={facts.aboutBy ? t("library.materials.viewer.find.aboutBy", { name: facts.aboutBy }) : null}
            >
                {facts.about}
            </Fact>
        );
    }
    if ((facts.keywords?.length ?? 0) > 0) {
        rows.push(
            <Fact key="keywords" id="keywords" label={t("library.materials.viewer.find.keywords")}>
                <span className="mt-vw-tags">
                    {facts.keywords.map((word) => (
                        <Tag key={word}>{word}</Tag>
                    ))}
                </span>
            </Fact>
        );
    }
    if (facts.excerpt || (facts.words ?? 0) > 0) {
        rows.push(
            <Fact
                key="text"
                id="text"
                label={t("library.materials.viewer.find.text")}
                sub={facts.words ? tc("library.materials.viewer.find.textWords", facts.words) : null}
            >
                {facts.excerpt ?? ""}
            </Fact>
        );
    }
    if (original) {
        rows.push(
            <Fact key="original" id="original" label={t("library.materials.viewer.find.original")}>
                {original}
            </Fact>
        );
    }
    if (m.subject) {
        rows.push(
            <Fact key="subject" id="subject" label={t("library.materials.viewer.find.subject")}>
                {m.subject}
            </Fact>
        );
    }
    return (
        <SectionBlock
            icon={Search}
            title={t("library.materials.viewer.find.title")}
            summary={t("library.materials.viewer.find.summary")}
            data-testid="library-viewer-find"
        >
            <BlockRows>
                {rows.length > 0 ? (
                    rows
                ) : (
                    <Callout tone="info" compact>
                        {t("library.materials.viewer.find.nothing")}
                    </Callout>
                )}
                {facts.indexed ? (
                    <Callout tone="info" compact icon={Lock}>
                        {t("library.materials.viewer.find.indexed")}
                    </Callout>
                ) : null}
            </BlockRows>
        </SectionBlock>
    );
}

function FromBlock({ m, place, projectName }: Pick<MaterialViewerProps, "m" | "place" | "projectName">) {
    const t = useT();
    const locale = useLocale();
    const at = materialAt(m);
    const origin = originText(t, m);
    const version = materialVersion(m);
    const size = materialSizeText(m.size, locale);
    const fileName = materialShownName(m);
    return (
        <SectionBlock icon={Box} title={t("library.materials.viewer.from.title")} data-testid="library-viewer-from">
            <BlockRows>
                {m.agent ? (
                    <Fact id="agent" label={t("library.materials.viewer.from.agent")}>
                        {m.agent}
                    </Fact>
                ) : null}
                {origin ? (
                    <Fact id="origin" label={t("library.materials.viewer.from.origin")}>
                        {origin}
                    </Fact>
                ) : null}
                {at ? (
                    <Fact id="date" label={t("library.materials.viewer.from.date")}>
                        {when(at, "moment", { locale })}
                    </Fact>
                ) : null}
                {m.link ? (
                    <Fact id="link" label={t("library.materials.viewer.from.address")} sub={linkHost(m.link) || null}>
                        {m.link}
                    </Fact>
                ) : null}
                {fileName ? (
                    <Fact
                        id="file"
                        label={t("library.materials.viewer.from.file")}
                        sub={version > 1 ? t("library.materials.version", { n: version }) : null}
                    >
                        {size ? `${fileName} · ${size}` : fileName}
                    </Fact>
                ) : null}
                {projectName ? (
                    <Fact id="project" label={t("library.materials.viewer.from.project")}>
                        {projectName}
                    </Fact>
                ) : null}
                <Fact id="place" label={t("library.materials.viewer.from.place")}>
                    {place}
                </Fact>
                <Fact id="state" label={t("library.materials.viewer.from.state")}>
                    <MaterialFormTag m={m} />
                </Fact>
            </BlockRows>
        </SectionBlock>
    );
}

export function InfoColumn(props: Pick<MaterialViewerProps, "m" | "place" | "projectName">) {
    const t = useT();
    return (
        <aside
            className="mt-vw-info df-tile-room"
            aria-label={t("library.materials.viewer.infoLabel")}
            data-testid="library-viewer-info"
        >
            <FindBlock m={props.m} />
            <FromBlock {...props} />
        </aside>
    );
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
    const { m, panelOpen, title, place, projectName, asks, infoOpen, pane, zoomRef, actions } = props;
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
    const facts = useMaterialFindFacts(m) ?? EmptyFindFacts;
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
                <BarTool
                    icon={Info}
                    pressed={infoShown}
                    label={t(infoShown ? "library.materials.viewer.infoHide" : "library.materials.viewer.info")}
                    testId="library-viewer-info-toggle"
                    onClick={() => (room ? actions.onInfoToggle() : setOver((v) => !v))}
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
                                pages={facts.pages}
                                mdMode={stage.mdMode}
                                onPage={stage.setPage}
                                onMdMode={stage.setMdMode}
                                where={readInPlace(m) && plan.path ? parentName(plan.path) : ""}
                            />
                            {fileFact ? <span className="mt-vw-foot-fact">{fileFact}</span> : null}
                        </div>
                    </div>
                )}
                {side || instead ? <InfoColumn m={m} place={place} projectName={projectName} /> : null}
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
