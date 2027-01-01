// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The mark of an image beside text (#3159, #3209) at several text sizes: in a message, at the start, in the middle and at the end
// of a line and where the text wraps, in each of its states, and over the message field. Each row says how far the centre of its
// marks is from the centre of the capitals beside them (+ is lower), and how much taller the marks make the lines than the words
// alone. The pictures are synthetic. ?theme=light shows the light theme.

import { useLayoutEffect, useRef, useState } from "react";
import { FieldText } from "../../moltenterm-shell/conversation/composer/composer-field";
import { markOf } from "../../moltenterm-shell/conversation/composer/composer-marks";
import { ConversationImages, MessageText } from "../../moltenterm-shell/conversation/conversation-images";
import { ImageMark } from "../../moltenterm-shell/conversation/image-mark";

import "../../moltenterm-shell/conversation/composer/composer.css";
import "../../moltenterm-shell/conversation/conversation.css";
import "../../moltenterm-shell/moltenterm-shell.css";

const query = new URLSearchParams(globalThis.location?.search);
if (query.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}

const Picture =
    "data:image/svg+xml," +
    encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="280" height="200"><rect width="280" height="200" fill="#4a3a5c"/><rect x="20" y="20" width="240" height="40" fill="#ffaa5a"/></svg>'
    );
const Sizes = [12, 13, 15, 18, 22];
const noop = () => {};

// How far the centre of each mark is from the centre of the capitals of the line it is in. A letter is measured where the browser
// draws it: an empty box on the baseline says where that is.
function measure(root: HTMLElement): { off: number[]; height: number } {
    const marks = Array.from(root.querySelectorAll<HTMLElement>(".mt-image-mark"));
    const style = getComputedStyle(root.querySelector("textarea") ?? root.firstElementChild);
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const cap = ctx.measureText("H").actualBoundingBoxAscent;
    const off = marks.map((mark) => {
        const probe = document.createElement("span");
        probe.style.cssText = "display:inline-block;width:0;height:0";
        const slot = mark.closest(".mt-composer-slot");
        (slot ?? mark.parentElement).insertBefore(probe, slot != null ? slot.firstChild : mark.nextSibling);
        const baseline = probe.getBoundingClientRect().bottom;
        const rect = mark.getBoundingClientRect();
        const centre = (rect.top + rect.bottom) / 2 - (baseline - cap / 2);
        probe.remove();
        return Math.round(centre * 100) / 100;
    });
    return { off, height: (root.firstElementChild as HTMLElement).getBoundingClientRect().height };
}

function Measured({ name, children }: { name: string; children: (bare: boolean) => React.ReactNode }) {
    const marked = useRef<HTMLDivElement>(null);
    const plain = useRef<HTMLDivElement>(null);
    const [said, setSaid] = useState("");
    useLayoutEffect(() => {
        void document.fonts.ready.then(() => {
            const { off, height } = measure(marked.current);
            const taller = Math.round((height - measure(plain.current).height) * 100) / 100;
            setSaid(`${off.join(" ")} · height +${taller}`);
        });
    }, []);
    return (
        <div className="flex items-start gap-4">
            <div className="w-[420px] shrink-0" ref={marked}>
                {children(false)}
            </div>
            <div className="invisible absolute w-[420px]" ref={plain} aria-hidden>
                {children(true)}
            </div>
            <div className="text-11 text-muted" data-testid="image-mark-measure">
                {name}: {said}
            </div>
        </div>
    );
}

// A blank as wide as a mark, which adds nothing to the height of a line.
const Bare = () => <span style={{ display: "inline-block", width: 50, height: 0 }} />;

function Line({ size, state }: { size: number; state: "picture" | "loading" | "gone" | "unread" }) {
    return (
        <Measured name={`message ${size} px, ${state}`}>
            {(bare) => {
                const mark = (n: number) =>
                    bare ? (
                        <Bare />
                    ) : (
                        <ImageMark
                            n={n}
                            src={state === "picture" ? Picture : ""}
                            gone={state === "gone"}
                            unread={state === "unread"}
                        />
                    );
                return (
                    <div className="mt-conv-me-text" style={{ fontSize: size, lineHeight: 1.6 }}>
                        {mark(1)} Half of these lines {mark(2)} hold an image beside their Words, and the text wraps
                        round {mark(3)}
                    </div>
                );
            }}
        </Measured>
    );
}

function Field({ size, refused }: { size: number; refused?: string }) {
    const marks = [markOf(0), markOf(1), markOf(2)];
    const words = `${marks[0]} Half of these lines ${marks[1]} hold an image beside their Words, and the text wraps round ${marks[2]}`;
    const images = marks.map((mark, i) => ({
        mark,
        id: `${i}`,
        mime: "image/svg+xml",
        bytes: 1,
        url: Picture,
        ...(i === 1 ? { refused } : {}),
    }));
    return (
        <Measured name={`field ${size} px${refused ? ", 2 not taken by the agent" : ""}`}>
            {(bare) => (
                <div className="mt-composer-box" style={{ "--mt-text-15": `${size}px` } as React.CSSProperties}>
                    <FieldText
                        fieldRef={null}
                        text={bare ? words.replace(/[\u{10F000}-\u{10F0FF}]/gu, "xxxxxx") : words}
                        images={images}
                        mentions={[]}
                        picked={null}
                        onOpenImage={noop}
                        onPlaceCaret={noop}
                        onChange={noop}
                    />
                </div>
            )}
        </Measured>
    );
}

// Not read the first time, there the second: a click on the mark reads it again.
let reads = 0;
const secondTime = () => {
    reads += 1;
    return reads === 1
        ? Promise.reject(new Error("EC-TIME: timeout waiting for response"))
        : Promise.resolve({ mime: "image/png", data: OnePixel });
};
const OnePixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

export function ImageMarkPreview() {
    return (
        <div className="flex flex-col gap-3 bg-surface-1 p-4 text-text-1" data-testid="image-mark-preview-page">
            {Sizes.map((size) => (
                <Line key={size} size={size} state="picture" />
            ))}
            <Line size={15} state="loading" />
            <Line size={15} state="gone" />
            <Line size={15} state="unread" />
            <div className="mt-conv-me-text w-[420px]" data-testid="image-mark-again">
                <ConversationImages blockId="preview-terminal" loadImage={secondTime}>
                    <MessageText text="Read again by a click" images={[{ n: 4, pos: 21 }]} at={1} />
                </ConversationImages>
            </div>
            <Field size={15} />
            <Field size={18} />
            <Field size={15} refused="imagemissing" />
        </div>
    );
}
