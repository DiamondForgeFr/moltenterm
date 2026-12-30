// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The text of the message field with the marks of its images (FR-CONV-003, #3159). The field is a plain text field, which holds
// the text, the caret, the selection, the undo and the input method; a mark is one character of it, drawn as a blank
// (composer-marks.ts). Over it lies the same text, unseen and out of the reach of assistive technology, so that each mark's
// picture stands over its blank whatever the lines do: both are one grid cell, wrap the same words in the same font and
// width, and scroll together, since the box around them scrolls. The copy is there only while the text holds a mark.
//
// What a screen reader hears is the field's own: a mark the arrows stop on is said by the live region (pickedWords).

import { useT } from "../../i18n/i18n";
import { ImageMark } from "../image-mark";
import type { DraftImage, FieldEditor } from "./composer-attach";
import { marksOf, partsOf } from "./composer-marks";

// Writes as typing does: the browser keeps the step in the field's undo and tells the field's own change handler.
export function editorOf(el: HTMLTextAreaElement): FieldEditor {
    return {
        selection: () => ({ start: el.selectionStart, end: el.selectionEnd }),
        holdsKeyboard: () => el === el.ownerDocument.activeElement,
        splice: (from, to, text) => {
            el.focus();
            el.setSelectionRange(from, to);
            if (from === to && text === "") {
                return true;
            }
            return el.ownerDocument.execCommand(text === "" ? "delete" : "insertText", false, text);
        },
    };
}

export function imageName(image: DraftImage): string {
    return image?.page || image?.name || "";
}

// The words said when the arrows stop on a mark: what it is, how it shows full size, and how it goes.
export function pickedWords(
    t: (key: string, vars?: Record<string, unknown>) => string,
    n: number,
    name: string
): string {
    const what = name ? t("conversation.image.markNamed", { n, name }) : t("conversation.image.mark", { n });
    return t("conversation.composer.imagePicked", { image: what });
}

// A text with its marks drawn in place. Marks that no image stands for draw nothing.
export function MarkedText({
    text,
    images,
    children,
}: {
    text: string;
    images: DraftImage[];
    children: (image: DraftImage, n: number, mark: string) => React.ReactNode;
}) {
    let n = 0;
    return (
        <>
            {partsOf(text).map((part, i) => {
                if ("text" in part) {
                    return part.text;
                }
                const image = images.find((candidate) => candidate.mark === part.mark);
                n += 1;
                return <span key={i}>{children(image, n, part.mark)}</span>;
            })}
        </>
    );
}

export function FieldText({
    fieldRef,
    text,
    images,
    picked,
    onOpenImage,
    ...field
}: {
    fieldRef: React.Ref<HTMLTextAreaElement>;
    text: string;
    images: DraftImage[];
    // The mark the arrows stopped on, "" for none.
    picked: string;
    onOpenImage: (mark: string) => void;
} & Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, "value" | "className" | "rows">) {
    const t = useT();
    const at = images.findIndex((image) => image.mark === picked);
    return (
        <div className="mt-composer-text">
            <textarea {...field} ref={fieldRef} className="mt-composer-field" rows={1} value={text} />
            {marksOf(text).length > 0 ? (
                <div className="mt-composer-marks" aria-hidden data-testid="composer-marks">
                    <MarkedText text={text} images={images}>
                        {(image, n, mark) => (
                            <span className="mt-composer-slot">
                                {mark}
                                <ImageMark
                                    n={n}
                                    src={image?.url ?? ""}
                                    name={imageName(image)}
                                    picked={mark === picked}
                                    inField
                                    onOpen={() => onOpenImage(mark)}
                                />
                            </span>
                        )}
                    </MarkedText>
                    {"\u200b"}
                </div>
            ) : null}
            <span className="sr-only" role="status" data-testid="composer-picked">
                {at >= 0 ? pickedWords(t, at + 1, imageName(images[at])) : ""}
            </span>
        </div>
    );
}
