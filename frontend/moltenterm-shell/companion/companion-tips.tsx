// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The companion's pasted images (FR-SHELL-018, #2455). The words of every tip are the suite's (suite/tips.tsx, one host
// at the root of the app); what stays here is what only the companion has: a pasted image's chip names its number with
// data-image, and this host listens to the panel for it. It opens the image's popover after a pause on hover and on
// keyboard focus, closes it as the suite's tips close, and shows the image full size when its chip is clicked.

import { TabRpcClient } from "@/app/store/wshrpcutil";
import { lazy, Suspense, useContext, useEffect, useMemo, useRef, useState } from "react";
import { sentPicture } from "../conversation/sent-pictures";
import { formatSize } from "../downloads/downloads-format";
import { useT } from "../i18n/i18n";
import { DominoLoader } from "../suite/suite";
import { TipSurface, useTipController } from "../suite/tips";
import { watchTip } from "../suite/tips-controller";
import { CloseTipsEvent, TipBoundaryAttr } from "../suite/tips-model";
import { ImageAccess, ImageAccessContext, useChipImage, useImagePixels } from "./companion-image-access";
import { CompanionImageCommand, CompanionRoute } from "./companion-model";
import {
    CompanionImage,
    imageBytes,
    ImageCache,
    ImageMaxHeight,
    ImageMaxWidth,
    imageSource,
    imageTargetOf,
    type ImageTip as ImageTipTarget,
} from "./companion-tips-model";
import "./companion-tips.css";

// The full-size image is an overlay of its own, loaded when a chip is first clicked.
const ImageDialog = lazy(() => import("./companion-image-dialog").then((m) => ({ default: m.ImageDialog })));

const ImageTimeoutMs = 20000;

export type ImageLoader = (n: number, at: number) => Promise<CompanionImage>;

export function readCompanionImage(target: string): ImageLoader {
    return (n, at) =>
        TabRpcClient.wshRpcCall(
            CompanionImageCommand,
            { blockid: target, n, at },
            { route: CompanionRoute, timeout: ImageTimeoutMs }
        );
}

// CompanionTips wraps a companion panel's content. Inside another one it does nothing: the outer host serves both.
export function CompanionTips({
    target,
    session,
    loadImage,
    children,
}: {
    // The companion's terminal, whose session holds the images.
    target: string;
    // The session shown (its path): an image is cached under it.
    session: string;
    // The way an image is read, wavesrv's by default (the preview and the tests give their own).
    loadImage?: ImageLoader;
    children: React.ReactNode;
}) {
    if (useContext(ImageAccessContext) != null) {
        return <>{children}</>;
    }
    return (
        <ImagesHost target={target} session={session} loadImage={loadImage}>
            {children}
        </ImagesHost>
    );
}

function ImagesHost({
    target,
    session,
    loadImage,
    children,
}: {
    target: string;
    session: string;
    loadImage?: ImageLoader;
    children: React.ReactNode;
}) {
    const rootRef = useRef<HTMLDivElement>(null);
    const [full, setFull] = useState<{ n: number; at: number }>(null);
    const cache = useMemo(() => new ImageCache(), []);
    const read = useMemo(() => loadImage ?? readCompanionImage(target), [loadImage, target]);
    useEffect(() => () => cache.clear(), [cache, session, target]);
    const access = useMemo<ImageAccess>(
        () => ({
            load: (n, at) => cache.load(`${target}|${session}|${n}|${at}`, () => read(n, at)),
            have: (n, at) => sentPicture(target, n, at),
        }),
        [cache, read, session, target]
    );
    const { controller, shown, id } = useTipController<ImageTipTarget>({
        resolve: (node) => imageTargetOf(node, rootRef.current?.parentElement),
        onAsk: (next) => {
            if (access.have(next.n, next.at) == null) {
                access.load(next.n, next.at).catch(() => {});
            }
        },
    });
    // The tips of the panel stay inside it, as the companion's always did: the page's edge is for the rest of the app.
    useEffect(() => {
        const panel = rootRef.current?.parentElement;
        panel?.setAttribute(TipBoundaryAttr, "");
        return () => panel?.removeAttribute(TipBoundaryAttr);
    }, []);
    useEffect(() => {
        const onClose = () => controller.close();
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                controller.escape();
            }
        };
        document.addEventListener(CloseTipsEvent, onClose);
        document.addEventListener("keydown", onKey, true);
        return () => {
            document.removeEventListener(CloseTipsEvent, onClose);
            document.removeEventListener("keydown", onKey, true);
        };
    }, [controller]);
    const element = shown?.element;
    useEffect(() => {
        if (element == null) {
            return;
        }
        return watchTip(element, { onGone: () => controller.close(), onChange: () => {} });
    }, [element, controller]);

    const onClick = (e: React.MouseEvent) => {
        const next = imageTargetOf(e.target, rootRef.current?.parentElement);
        if (next == null) {
            return;
        }
        e.preventDefault();
        controller.close();
        setFull({ n: next.n, at: next.at });
    };

    return (
        <ImageAccessContext.Provider value={access}>
            <div
                ref={rootRef}
                className="contents"
                onPointerOver={(e) => controller.pointerOver(e)}
                onPointerOut={(e) => controller.pointerOut(e)}
                onPointerDown={() => controller.close()}
                onFocus={(e) => controller.focus(e)}
                onBlur={(e) => controller.blur(e)}
                onClick={onClick}
            >
                {children}
            </div>
            {shown != null ? (
                <TipSurface
                    key={`image-${shown.n}`}
                    element={shown.element}
                    id={id}
                    kind="image"
                    maxWidth={ImageMaxWidth + 24}
                    boundary={rootRef.current?.parentElement}
                >
                    <ImageTip n={shown.n} at={shown.at} />
                </TipSurface>
            ) : null}
            {full != null ? (
                <Suspense fallback={null}>
                    <ImageDialog n={full.n} at={full.at} onClose={() => setFull(null)} />
                </Suspense>
            ) : null}
        </ImageAccessContext.Provider>
    );
}

// The image's own popover: the image fitted in the bounds, its size in pixels and bytes, or why there is none.
export function ImageTip({ n, at }: { n: number; at: number }) {
    const { image, unread } = useChipImage(n, at);
    const [pixels, setPixels] = useImagePixels(image);
    return <ImageTipView n={n} image={image} unread={unread} pixels={pixels} onPixels={setPixels} />;
}

// undefined: being read; null: not found, or not read for now (unread).
export function ImageTipView({
    n,
    image,
    unread = false,
    pixels,
    onPixels,
}: {
    n: number;
    image: CompanionImage;
    unread?: boolean;
    pixels: [number, number];
    onPixels: (pixels: [number, number]) => void;
}) {
    const t = useT();
    if (image === undefined) {
        return (
            <span className="mt-tip-note" data-testid="companion-image-loading">
                <DominoLoader className="mr-1.5" />
                {t("common.loading")}
            </span>
        );
    }
    if (image === null) {
        return (
            <span className="mt-tip-note" data-testid="companion-image-unavailable">
                {t(unread ? "companion.image.unread" : "companion.image.unavailable")}
            </span>
        );
    }
    const bytes = formatSize(imageBytes(image));
    return (
        <span className="mt-tip-image" data-testid="companion-image-preview">
            <img
                src={imageSource(image)}
                alt={t("companion.image.alt", { n })}
                style={{ maxWidth: ImageMaxWidth, maxHeight: ImageMaxHeight }}
                onLoad={(e) => onPixels([e.currentTarget.naturalWidth, e.currentTarget.naturalHeight])}
            />
            <span className="mt-tip-meta tabular-nums">
                {pixels != null ? t("companion.image.size", { width: pixels[0], height: pixels[1], bytes }) : bytes}
            </span>
        </span>
    );
}
