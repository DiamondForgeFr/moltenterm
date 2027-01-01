// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The text of the message field with the marks of its images and of the agents it names (FR-CONV-003, #3159, #842). The field
// is a plain text field, which holds the text, the caret, the selection, the undo and the input method; a mark is one character
// of it, drawn as a blank (composer-marks.ts). Over it lies the same text, unseen and out of the reach of assistive technology,
// so that each mark's picture or name stands over its blank whatever the lines do: both are one grid cell, wrap the same words
// in the same font and width, and scroll together, since the box around them scrolls. The copy is there only while the text
// holds a mark.
//
// What a screen reader hears is the field's own: a mark the arrows stop on is said by the live region (pickedWords,
// pickedAgentWords).

import { useT } from "../../i18n/i18n";
import { ImageMark } from "../image-mark";
import { AgentMark, pickedAgentWords } from "./agent-mark";
import type { Mention } from "./composer-agents";
import type { DraftImage, FieldEditor } from "./composer-attach";
import { isAgentMark, marksOf, partsOf, type PickedMark } from "./composer-marks";
import { isKeptKey } from "./shared-draft";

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

type Say = (key: string, vars?: Record<string, unknown>) => string;

// An image that was pasted in the agent's terminal is in the message all the same: only its picture is not here.
export function goneWords(t: Say, image: DraftImage, n: number): string {
    return image != null && !isKeptKey(image.id) ? t("conversation.composer.imageInTerminal", { n }) : undefined;
}

// Why the agent did not take an image, by what wavesrv says of it (InputReasonImage* in pkg/molten/termupdate).
const RefusedKeys: Record<string, string> = {
    imagemissing: "conversation.composer.imageRefusedMissing",
    imagegone: "conversation.composer.imageRefusedGone",
    imageunsafe: "conversation.composer.imageRefusedUnsafe",
    imagebase: "conversation.composer.imageRefusedBase",
};

// Why, and what to do about it. An image whose copy is gone is only to be added again. "" for one that was not refused.
function refusedWords(t: Say, image: DraftImage, n: number, howKey: string): string {
    if (!image?.refused) {
        return "";
    }
    const reason = t(RefusedKeys[image.refused] ?? RefusedKeys.imagemissing, { n });
    return image.refused === "imagegone" ? reason : t(howKey, { reason });
}

// The words said when the arrows stop on a mark: what it is, what Enter does, and how it goes.
export function pickedWords(t: Say, n: number, image: DraftImage): string {
    if (image?.refused) {
        return refusedWords(t, image, n, "conversation.composer.imageRefusedPicked");
    }
    const name = imageName(image);
    const what = name ? t("conversation.image.markNamed", { n, name }) : t("conversation.image.mark", { n });
    return t("conversation.composer.imagePicked", { image: what });
}

// A text with its marks drawn in place. A mark nothing stands for draws nothing. at: where the mark is in the text, since an
// agent may be named twice.
export function MarkedText({
    text,
    images,
    mentions = [],
    agent,
    children,
}: {
    text: string;
    images: DraftImage[];
    mentions?: Mention[];
    agent: (mention: Mention, mark: string, at: number) => React.ReactNode;
    children: (image: DraftImage, n: number, mark: string) => React.ReactNode;
}) {
    let n = 0;
    let at = 0;
    return (
        <>
            {partsOf(text).map((part, i) => {
                const from = at;
                if ("text" in part) {
                    at += part.text.length;
                    return part.text;
                }
                at += part.mark.length;
                if (isAgentMark(part.mark)) {
                    const mention = mentions.find((candidate) => candidate.mark === part.mark);
                    return mention == null ? null : <span key={i}>{agent(mention, part.mark, from)}</span>;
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
    mentions,
    picked,
    onOpenImage,
    onPlaceCaret,
    ...field
}: {
    fieldRef: React.Ref<HTMLTextAreaElement>;
    text: string;
    images: DraftImage[];
    mentions: Mention[];
    // The mark the arrows stopped on, null for none.
    picked: PickedMark;
    onOpenImage: (mark: string) => void;
    // A click on what cannot be opened, an agent: the caret goes there.
    onPlaceCaret: (at: number) => void;
} & Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, "value" | "className" | "rows">) {
    const t = useT();
    const at = images.findIndex((image) => image.mark === picked?.mark);
    const named = mentions.find((mention) => mention.mark === picked?.mark);
    const said = named != null ? pickedAgentWords(t, named) : at >= 0 ? pickedWords(t, at + 1, images[at]) : "";
    return (
        <div className="mt-composer-text">
            <textarea {...field} ref={fieldRef} className="mt-composer-field" rows={1} value={text} />
            {marksOf(text).length > 0 ? (
                <div className="mt-composer-marks" aria-hidden data-testid="composer-marks">
                    <MarkedText
                        text={text}
                        images={images}
                        mentions={mentions}
                        agent={(mention, mark, from) => (
                            <span className="mt-composer-slot">
                                {mark}
                                <AgentMark
                                    mention={mention}
                                    picked={mark === picked?.mark && from === picked.from}
                                    onPlace={() => onPlaceCaret(from + mark.length)}
                                />
                            </span>
                        )}
                    >
                        {(image, n, mark) => (
                            <span className="mt-composer-slot">
                                {mark}
                                <ImageMark
                                    n={n}
                                    src={image?.refused ? "" : (image?.url ?? "")}
                                    name={imageName(image)}
                                    gone={image?.gone}
                                    goneWords={goneWords(t, image, n)}
                                    picked={mark === picked?.mark}
                                    inField
                                    unread={!!image?.refused}
                                    unreadWords={refusedWords(t, image, n, "conversation.composer.imageRefusedTip")}
                                    onOpen={() => onOpenImage(mark)}
                                    onRetry={() => onOpenImage(mark)}
                                />
                            </span>
                        )}
                    </MarkedText>
                    {"\u200b"}
                </div>
            ) : null}
            <span className="sr-only" role="status" data-testid="composer-picked">
                {said}
            </span>
        </div>
    );
}
