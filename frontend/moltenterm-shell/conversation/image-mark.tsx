// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// An image at its place in the text of a message (FR-CONV-003, #3159): a small picture and its number, in the line. The pointer
// on it or the keyboard's focus shows the picture above it, and a click or Enter shows it full size. The message field, a
// message on its way and a recorded message draw the same mark. Only presentation: where the picture comes from is the caller's.

import { ImageOff, RotateCw } from "lucide-react";
import { useId, useState } from "react";
import { useT } from "../i18n/i18n";
import { DominoLoader } from "../suite/suite";
import { TipSurface } from "../suite/tips";
import "./image-mark.css";

const PreviewWidth = 320;

export type ImageMarkProps = {
    // The number the text calls it by.
    n: number;
    // The address of the picture: "" while it is on its way.
    src: string;
    // What it is the picture of: the name of the file, or of the page.
    name?: string;
    // The picture cannot be read: the mark says so.
    gone?: boolean;
    // Why, when it is not that it could not be read.
    goneWords?: string;
    // The picture was not read for now: the mark says so, and a click reads it again.
    unread?: boolean;
    // Why, when it is not that it was not read, and what a click does then.
    unreadWords?: string;
    // The mark is the selection of the field it is written in.
    picked?: boolean;
    // The mark is drawn over the text of a field, which keeps the keyboard and says the mark in its own words.
    inField?: boolean;
    onOpen?: () => void;
    onRetry?: () => void;
};

export function ImageMark({
    n,
    src,
    name,
    gone = false,
    goneWords,
    unread = false,
    unreadWords,
    picked = false,
    inField = false,
    onOpen,
    onRetry,
}: ImageMarkProps) {
    const t = useT();
    const previewId = useId();
    const [mark, setMark] = useState<HTMLButtonElement>(null);
    const [over, setOver] = useState(false);
    const [focused, setFocused] = useState(false);
    const waiting = src === "" && !gone && !unread;
    const words = gone
        ? (goneWords ?? t("conversation.image.gone", { n }))
        : unread
          ? (unreadWords ?? t("conversation.image.unread", { n }))
          : name
            ? t("conversation.image.markNamed", { n, name })
            : t("conversation.image.mark", { n });
    const shown = src !== "" && mark != null && (over || focused || picked);
    return (
        <>
            <button
                type="button"
                ref={setMark}
                className="mt-image-mark"
                data-picked={picked ? "" : undefined}
                data-gone={gone ? "" : undefined}
                tabIndex={inField ? -1 : undefined}
                aria-label={words}
                aria-busy={waiting ? true : undefined}
                aria-describedby={shown && !inField ? previewId : undefined}
                data-unread={unread ? "" : undefined}
                data-tip={gone || unread ? words : undefined}
                // The field keeps the keyboard, and its caret where it was.
                onMouseDown={inField ? (e) => e.preventDefault() : undefined}
                onPointerEnter={() => setOver(true)}
                onPointerLeave={() => setOver(false)}
                onFocus={(e) => setFocused(e.currentTarget.matches(":focus-visible"))}
                onBlur={() => setFocused(false)}
                onClick={() => {
                    setOver(false);
                    if (src !== "") {
                        onOpen?.();
                    } else if (unread) {
                        onRetry?.();
                    }
                }}
                data-testid="image-mark"
                data-n={n}
            >
                {src !== "" ? (
                    <img src={src} alt="" draggable={false} />
                ) : (
                    <span className="mt-image-mark-blank">
                        {gone ? (
                            <ImageOff size={12} aria-hidden />
                        ) : unread ? (
                            <RotateCw size={12} aria-hidden />
                        ) : (
                            <DominoLoader />
                        )}
                    </span>
                )}
                <span className="mt-image-mark-n" aria-hidden>
                    {n}
                </span>
            </button>
            {shown ? (
                <TipSurface element={mark} id={previewId} kind="picture" placement="top-start" maxWidth={PreviewWidth}>
                    <MarkPreview n={n} src={src} name={name} byKey={!over} />
                </TipSurface>
            ) : null}
        </>
    );
}

// byKey: the keyboard is on the mark, not the pointer: what shows the image full size is Enter.
export function MarkPreview({
    n,
    src,
    name,
    byKey = false,
}: {
    n: number;
    src: string;
    name?: string;
    byKey?: boolean;
}) {
    const t = useT();
    return (
        <span className="mt-image-preview" data-testid="image-mark-preview">
            <img src={src} alt="" />
            <span className="mt-image-preview-note">
                <span className="mt-image-preview-name">{name || t("conversation.image.mark", { n })}</span>
                <span>{t(byKey ? "conversation.image.enlargeKey" : "conversation.image.enlarge")}</span>
            </span>
        </span>
    );
}
