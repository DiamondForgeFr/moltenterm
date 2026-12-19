// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the materials viewer draws for each kind of material, and the controls of its foot (FR-MAT-019, #3004). A page is
// the sandboxed frame of a capability address, a PDF the native viewer one page at a time, an image fitted or zoomed, a
// Markdown file rendered by the on-demand renderer, a data file coloured, a link or a card the address and the actions.
// Nothing here reaches the network: every address is the app's own backend.

import { getWebServerEndpoint } from "@/util/endpoints";
import { ChevronDown, ChevronUp, FileX, Globe, Lock, Minus, Plus, ShieldAlert } from "lucide-react";
import { lazy, ReactNode, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { TFunction, useLocale, useT, useTCount } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { SegmentedControl } from "../suite/controls";
import { DominoLoader } from "../suite/suite";
import { logoUrl } from "../workspace-project";
import { LocalText, usePreviewResource } from "./materials-viewer-hooks";
import {
    clampPage,
    clampZoom,
    dataDoc,
    DataFormat,
    DataTokenKind,
    fitScale,
    nextZoom,
    pdfPageUrl,
    pinchStep,
    stripFrontMatter,
    ViewerMaxLines,
    ViewerPlan,
    wordCount,
    zoomText,
} from "./materials-viewer-model";

// The Markdown renderer (react-markdown and its plugin) loads with the first Markdown file the viewer draws.
const MaterialMarkdown = lazy(() =>
    import("./materials-viewer-markdown").then((m) => ({ default: m.MaterialMarkdown }))
);

type Size = { width: number; height: number };

// ---------- Zoom of an image ----------

export type ImageZoom = {
    mode: "fit" | "scale";
    natural: Size;
    effective: number;
    setNatural: (size: Size) => void;
    setBox: (size: Size) => void;
    fit: () => void;
    actual: () => void;
    step: (dir: 1 | -1) => void;
};

export function useImageZoom(): ImageZoom {
    const [mode, setMode] = useState<"fit" | "scale">("fit");
    const [scale, setScale] = useState(1);
    const [natural, setNatural] = useState<Size>(null);
    const [box, setBox] = useState<Size>(null);
    const effective = mode === "fit" ? fitScale(box, natural) : scale;
    return {
        mode,
        natural,
        effective,
        setNatural,
        setBox,
        fit: () => setMode("fit"),
        actual: () => {
            setScale(1);
            setMode("scale");
        },
        step: (dir) => {
            setScale(clampZoom(nextZoom(effective, dir)));
            setMode("scale");
        },
    };
}

// ---------- What the stage says when it cannot draw ----------

function StageNote({ icon: Icon, children }: { icon?: typeof Globe; children: ReactNode }) {
    return (
        <div className="mt-vw-note" role="status">
            {Icon ? <Icon aria-hidden /> : null}
            <span>{children}</span>
        </div>
    );
}

function Waiting() {
    const t = useT();
    return <DominoLoader size="card" label={t("library.materials.viewer.loading")} />;
}

// ---------- The kinds ----------

function PageStage({ path, name }: { path: string; name: string }) {
    const t = useT();
    const lease = usePreviewResource(path, "page");
    if (lease.failed) {
        return <StageNote icon={FileX}>{t("library.materials.viewer.pageFailed")}</StageNote>;
    }
    if (!lease.url) {
        return <Waiting />;
    }
    // allow-scripts without allow-same-origin: the page runs its own scripts and reaches nothing of the app. The policy
    // that goes with the address (no network at all) is the backend's (pkg/web/preview_capability.go).
    return (
        <iframe
            className="mt-vw-frame is-page"
            name="materialpage"
            aria-label={name}
            src={lease.url}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            data-testid="library-viewer-page"
        />
    );
}

function PdfStage({ path, name, page }: { path: string; name: string; page: number }) {
    const t = useT();
    const lease = usePreviewResource(path, "pdf");
    if (lease.failed) {
        return <StageNote icon={FileX}>{t("library.materials.viewer.pdfFailed")}</StageNote>;
    }
    if (!lease.url) {
        return <Waiting />;
    }
    // One page at a time: the frame loads again for each (the page is in the address' fragment), and a shield over it keeps
    // the native viewer from scrolling to the next page, which is the foot's job.
    return (
        <div className="mt-vw-pdf">
            <iframe
                key={page}
                className="mt-vw-frame"
                name="pdfview"
                aria-label={name}
                src={pdfPageUrl(lease.url, page)}
                referrerPolicy="no-referrer"
                data-testid="library-viewer-pdf"
            />
            <div className="mt-vw-shield" aria-hidden />
        </div>
    );
}

function ImageStage({ path, name, version, zoom }: { path: string; name: string; version: number; zoom: ImageZoom }) {
    const t = useT();
    const roomRef = useRef<HTMLDivElement>(null);
    const [failed, setFailed] = useState(false);
    const { setBox } = zoom;
    const stepRef = useRef(zoom.step);
    stepRef.current = zoom.step;
    useLayoutEffect(() => {
        const room = roomRef.current;
        if (room == null) {
            return;
        }
        const measure = () => setBox({ width: room.clientWidth, height: room.clientHeight });
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(room);
        return () => observer.disconnect();
    }, [setBox, failed]);
    // A listener of its own: React's onWheel is passive, and the pinch must not zoom the page behind the picture.
    useEffect(() => {
        const room = roomRef.current;
        if (room == null) {
            return;
        }
        let carry = 0;
        const onWheel = (e: WheelEvent) => {
            if (!e.ctrlKey) {
                return;
            }
            e.preventDefault();
            const next = pinchStep(carry, e.deltaY);
            carry = next.carry;
            if (next.dir !== 0) {
                stepRef.current(next.dir);
            }
        };
        room.addEventListener("wheel", onWheel, { passive: false });
        return () => room.removeEventListener("wheel", onWheel);
    }, [failed]);
    useEffect(() => {
        setFailed(false);
    }, [path]);
    if (failed) {
        return <StageNote icon={FileX}>{t("library.materials.viewer.imageFailed")}</StageNote>;
    }
    const sized = zoom.natural != null && zoom.effective > 0;
    return (
        <div ref={roomRef} className="mt-vw-image" data-mode={zoom.mode}>
            <img
                src={logoUrl(getWebServerEndpoint(), path) + (version ? `&v=${version}` : "")}
                alt={name}
                draggable={false}
                decoding="async"
                data-testid="library-viewer-image"
                style={
                    sized
                        ? { width: zoom.natural.width * zoom.effective, height: zoom.natural.height * zoom.effective }
                        : undefined
                }
                onLoad={(e) =>
                    zoom.setNatural({
                        width: e.currentTarget.naturalWidth,
                        height: e.currentTarget.naturalHeight,
                    })
                }
                onError={() => setFailed(true)}
            />
        </div>
    );
}

function ReadNotice({ truncated, more, lines }: { truncated: boolean; more: boolean; lines?: number }) {
    const t = useT();
    if (!truncated && !more) {
        return null;
    }
    return (
        <div className="mt-vw-more" role="note" data-testid="library-viewer-more">
            {lines != null && more
                ? t("library.materials.viewer.moreLines", { lines })
                : t("library.materials.viewer.moreFile")}
        </div>
    );
}

function MarkdownStage({ text, mode }: { text: LocalText; mode: "rendered" | "source" }) {
    const t = useT();
    if (text.status === "loading") {
        return <Waiting />;
    }
    if (text.status === "failed") {
        return <StageNote icon={FileX}>{t("library.materials.viewer.readFailed")}</StageNote>;
    }
    const { read } = text;
    if (mode === "source") {
        return (
            <div className="mt-vw-doc is-source" data-testid="library-viewer-source">
                <pre>{read.text}</pre>
                <ReadNotice truncated={read.truncated} more={false} />
            </div>
        );
    }
    const body = stripFrontMatter(read.text);
    return (
        <div className="mt-vw-doc is-md" data-testid="library-viewer-markdown">
            <Suspense fallback={<pre>{body}</pre>}>
                <MaterialMarkdown text={body} />
            </Suspense>
            <ReadNotice truncated={read.truncated} more={false} />
        </div>
    );
}

const TokenClass: Record<DataTokenKind, string> = {
    k: "is-key",
    s: "is-string",
    n: "is-number",
    p: "is-punct",
    x: "",
};

function DataStage({ text, format }: { text: LocalText; format: DataFormat }) {
    const t = useT();
    const doc = useMemo(() => (text.status === "ready" ? dataDoc(text.read.text, format) : null), [text, format]);
    if (text.status === "loading") {
        return <Waiting />;
    }
    if (text.status === "failed" || doc == null) {
        return <StageNote icon={FileX}>{t("library.materials.viewer.readFailed")}</StageNote>;
    }
    if (doc.lines.length === 0) {
        return <StageNote>{t("library.materials.viewer.empty")}</StageNote>;
    }
    return (
        <div className="mt-vw-doc is-data" data-testid="library-viewer-data">
            <pre>
                {doc.lines.map((line) => (
                    <div key={line.n} className="mt-vw-line">
                        <span className="mt-vw-ln">{line.n}</span>
                        <span className="mt-vw-code">
                            {line.tokens.map((token, i) => (
                                <span key={i} className={TokenClass[token.kind]}>
                                    {token.text}
                                </span>
                            ))}
                            {line.cut ? <span className="is-punct">…</span> : null}
                        </span>
                    </div>
                ))}
            </pre>
            <ReadNotice truncated={text.read.truncated} more={doc.moreLines} lines={ViewerMaxLines} />
        </div>
    );
}

function LinkStage({ address, host, actions }: { address: string; host: string; actions: ReactNode }) {
    const t = useT();
    return (
        <div className="mt-vw-card" data-testid="library-viewer-link">
            <Globe aria-hidden />
            <b>{host || address}</b>
            {host && address ? <span className="mt-vw-card-address">{address}</span> : null}
            <span>{t("library.materials.viewer.link")}</span>
            <div className="mt-vw-card-acts">{actions}</div>
        </div>
    );
}

function CardStage({ reason, name, actions }: { reason: ViewerPlan["reason"]; name: string; actions: ReactNode }) {
    const t = useT();
    const Icon = reason === "held" ? Lock : reason === "gone" ? FileX : ShieldAlert;
    return (
        <div className="mt-vw-card" data-testid="library-viewer-card" data-reason={reason}>
            <Icon aria-hidden />
            <b>{name}</b>
            <span>{t(`library.materials.viewer.card.${reason ?? "type"}`)}</span>
            <div className="mt-vw-card-acts">{actions}</div>
        </div>
    );
}

// ---------- The stage ----------

export type StageProps = {
    plan: ViewerPlan;
    name: string;
    address: string;
    host: string;
    // The material's current version, which the address of a picture carries so a new version is not shown from the cache.
    version: number;
    text: LocalText;
    zoom: ImageZoom;
    page: number;
    mdMode: "rendered" | "source";
    // The buttons of a link or a card: the one way out, show in folder, copy the link.
    actions: ReactNode;
};

export function ViewerStage({ plan, name, address, host, version, text, zoom, page, mdMode, actions }: StageProps) {
    switch (plan.kind) {
        case "page":
            return <PageStage path={plan.path} name={name} />;
        case "pdf":
            return <PdfStage path={plan.path} name={name} page={page} />;
        case "image":
            return <ImageStage path={plan.path} name={name} version={version} zoom={zoom} />;
        case "markdown":
            return <MarkdownStage text={text} mode={mdMode} />;
        case "data":
            return <DataStage text={text} format={plan.format ?? "plain"} />;
        case "link":
            return <LinkStage address={address} host={host} actions={actions} />;
    }
    return <CardStage reason={plan.reason} name={name} actions={actions} />;
}

// ---------- The foot's own controls, by kind ----------

export type FootProps = {
    plan: ViewerPlan;
    text: LocalText;
    zoom: ImageZoom;
    page: number;
    pages?: number;
    mdMode: "rendered" | "source";
    onPage: (page: number) => void;
    onMdMode: (mode: "rendered" | "source") => void;
    // The material is read where it is, not from a kept copy: its folder, the foot says so.
    where: string;
};

function PagerButton({
    dir,
    label,
    disabled,
    onClick,
}: {
    dir: 1 | -1;
    label: string;
    disabled: boolean;
    onClick: () => void;
}) {
    const Icon = dir > 0 ? ChevronDown : ChevronUp;
    return (
        <MoltenButton
            type="button"
            variant="icon"
            size="sm"
            className="mt-vw-foot-btn"
            data-tip={label}
            aria-label={label}
            disabled={disabled}
            onClick={onClick}
        >
            <Icon aria-hidden />
        </MoltenButton>
    );
}

function FitSegment({ zoom }: { zoom: ImageZoom }) {
    const t = useT();
    const percent = Math.round(zoom.effective * 100);
    return (
        <SegmentedControl
            size="sm"
            label={t("library.materials.viewer.zoom")}
            selected={zoom.mode === "fit" ? "fit" : percent === 100 ? "actual" : ""}
            onSelect={(value) => (value === "fit" ? zoom.fit() : zoom.actual())}
            segments={[
                { value: "fit", label: t("library.materials.viewer.fit") },
                { value: "actual", label: t("library.materials.viewer.actual") },
            ]}
            data-testid="library-viewer-zoom"
        />
    );
}

function sizeText(t: TFunction, zoom: ImageZoom, locale: string): string {
    if (zoom.natural == null) {
        return "";
    }
    const size = t("library.materials.viewer.size", { width: zoom.natural.width, height: zoom.natural.height });
    return `${size} · ${zoomText(zoom.effective, locale)}`;
}

export function ViewerFootControls({ plan, text, zoom, page, pages, mdMode, onPage, onMdMode, where }: FootProps) {
    const t = useT();
    const tc = useTCount();
    const locale = useLocale();
    switch (plan.kind) {
        case "image":
            return (
                <>
                    <FitSegment zoom={zoom} />
                    <MoltenButton
                        type="button"
                        variant="icon"
                        size="sm"
                        className="mt-vw-foot-btn"
                        data-tip={t("library.materials.viewer.zoomOut")}
                        aria-label={t("library.materials.viewer.zoomOut")}
                        onClick={() => zoom.step(-1)}
                    >
                        <Minus aria-hidden />
                    </MoltenButton>
                    <MoltenButton
                        type="button"
                        variant="icon"
                        size="sm"
                        className="mt-vw-foot-btn"
                        data-tip={t("library.materials.viewer.zoomIn")}
                        aria-label={t("library.materials.viewer.zoomIn")}
                        onClick={() => zoom.step(1)}
                    >
                        <Plus aria-hidden />
                    </MoltenButton>
                    <span className="mt-vw-foot-fact">{sizeText(t, zoom, locale)}</span>
                </>
            );
        case "pdf":
            return (
                <>
                    <PagerButton
                        dir={-1}
                        label={t("library.materials.viewer.pagePrevious")}
                        disabled={page <= 1}
                        onClick={() => onPage(clampPage(page - 1, pages))}
                    />
                    <span className="mt-vw-foot-fact" data-testid="library-viewer-page-number">
                        {pages != null && pages > 0
                            ? t("library.materials.viewer.pageOf", { page, pages })
                            : t("library.materials.viewer.pageN", { page })}
                    </span>
                    <PagerButton
                        dir={1}
                        label={t("library.materials.viewer.pageNext")}
                        disabled={pages != null && pages > 0 && page >= pages}
                        onClick={() => onPage(clampPage(page + 1, pages))}
                    />
                </>
            );
        case "markdown":
            return (
                <>
                    <SegmentedControl
                        size="sm"
                        label={t("library.materials.viewer.view")}
                        selected={mdMode}
                        onSelect={onMdMode}
                        segments={[
                            { value: "rendered", label: t("library.materials.viewer.rendered") },
                            { value: "source", label: t("library.materials.viewer.source") },
                        ]}
                        data-testid="library-viewer-mode"
                    />
                    {text.status === "ready" ? (
                        <span className="mt-vw-foot-fact">
                            {tc("library.materials.viewer.words", wordCount(text.read.text))}
                        </span>
                    ) : null}
                </>
            );
        case "data":
            return where ? (
                <span className="mt-vw-foot-fact">{t("library.materials.viewer.readIn", { where })}</span>
            ) : null;
    }
    return null;
}
