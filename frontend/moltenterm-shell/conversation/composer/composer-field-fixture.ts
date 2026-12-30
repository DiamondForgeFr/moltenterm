// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The message field under a writer's hands, in a test with no DOM: the real ComposerView (component-fixture.ts) and a text field
// that does what a browser's does with a key its handler let through. A letter takes the place of the selection, an arrow leaves
// the selection by its side, Enter starts a line, a delete takes the character beside the caret, and the change, the selection
// and the blur are told to the view's own handlers, on what it draws at that moment.

import { globalStore } from "@/app/store/jotaiStore";
import { runComponent } from "../../component-fixture";
import { emptyConversation } from "../conversation-model";
import { FieldText } from "./composer-field";
import type { ComposerModel } from "./composer-model";
import { ComposerView } from "./composer-view";

// composing: the key is the input method's, which the browser still tells the field about.
type Mods = {
    shiftKey?: boolean;
    altKey?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    repeat?: boolean;
    composing?: boolean;
};

// copied: what a copy of the field put on the clipboard, by its type.
export type Clip = { files?: File[]; text?: string; copied?: Record<string, string> };

// The length of the character before or after a place, a mark's two units included.
function charBefore(text: string, at: number): number {
    const code = at >= 2 ? text.codePointAt(at - 2) : 0;
    return at === 0 ? 0 : code > 0xffff ? 2 : 1;
}

function charAfter(text: string, at: number): number {
    return at >= text.length ? 0 : text.codePointAt(at) > 0xffff ? 2 : 1;
}

export function openField(model: ComposerModel) {
    const view = runComponent(ComposerView, { model, state: emptyConversation("ready") }, globalStore);
    const field = () => view.one((element) => element.type === FieldText).props;
    const page = {
        activeElement: null as unknown,
        execCommand: (command: string, _ui: boolean, text: string) => {
            put(command === "delete" ? "" : text, command === "delete" ? "deleteContentBackward" : "insertText");
            return true;
        },
    };
    let moved = false;
    const el = {
        value: model.text(),
        selectionStart: model.text().length,
        selectionEnd: model.text().length,
        ownerDocument: page,
        focus: () => {
            page.activeElement = el;
        },
        setSelectionRange: (start: number, end: number) => {
            moved ||= start !== el.selectionStart || end !== el.selectionEnd;
            el.selectionStart = start;
            el.selectionEnd = end;
        },
    };
    // The field shows what the view holds; a text it did not type itself leaves the caret at its end.
    const show = () => {
        const text = field().text as string;
        if (el.value !== text) {
            el.value = text;
            el.setSelectionRange(text.length, text.length);
        }
        view.tree();
    };
    const put = (text: string, inputType: string) => {
        const { selectionStart, selectionEnd, value } = el;
        el.value = value.slice(0, selectionStart) + text + value.slice(selectionEnd);
        el.setSelectionRange(selectionStart + text.length, selectionStart + text.length);
        field().onChange({ target: el, nativeEvent: { inputType } });
        show();
    };
    // A browser tells the selection moved after the handler that moved it, and only while the field has the keyboard.
    const settle = () => {
        show();
        while (moved && page.activeElement === el) {
            moved = false;
            field().onSelect({ currentTarget: el });
            show();
        }
        moved = false;
    };
    const take = (before: number, after: number, inputType: string) => {
        if (el.selectionStart === el.selectionEnd) {
            el.setSelectionRange(el.selectionStart - before, el.selectionEnd + after);
        }
        put("", inputType);
    };
    const arrow = (step: number, side: number) => {
        const at = el.selectionStart === el.selectionEnd ? el.selectionStart + step : side;
        el.setSelectionRange(at, at);
    };
    const byItself = (key: string, mods: Mods) => {
        if (key === "Enter") {
            put("\n", "insertLineBreak");
        } else if (key === "Backspace") {
            take(charBefore(el.value, el.selectionStart), 0, "deleteContentBackward");
        } else if (key === "Delete") {
            take(0, charAfter(el.value, el.selectionStart), "deleteContentForward");
        } else if (key === "ArrowLeft") {
            arrow(-charBefore(el.value, el.selectionStart), el.selectionStart);
        } else if (key === "ArrowRight") {
            arrow(charAfter(el.value, el.selectionStart), el.selectionEnd);
        } else if (Array.from(key).length === 1 && !mods.ctrlKey && !mods.metaKey) {
            put(key, "insertText");
        }
    };
    const press = (key: string, { composing = false, ...mods }: Mods = {}) => {
        let prevented = false;
        field().onKeyDown({
            key,
            keyCode: 0,
            repeat: false,
            shiftKey: false,
            altKey: false,
            ctrlKey: false,
            metaKey: false,
            ...mods,
            nativeEvent: { isComposing: composing },
            currentTarget: el,
            preventDefault: () => {
                prevented = true;
            },
            stopPropagation: () => {},
        });
        if (!prevented && !composing) {
            byItself(key, mods);
        }
        settle();
    };
    const dataOf = ({ files = [], text = "", copied = {} }: Clip) => ({
        files,
        getData: (type: string) => copied[type] ?? (type === "text/plain" ? text : ""),
    });
    const clip = (handler: "onCopy" | "onCut") => {
        const copied: Record<string, string> = {};
        field()[handler]({
            currentTarget: el,
            clipboardData: { setData: (type: string, value: string) => (copied[type] = value) },
            preventDefault: () => {},
        });
        settle();
        return copied;
    };
    view.one("composer-box").props.ref({ clientWidth: 776 });
    const files = { opened: 0 };
    view.one("composer-image-input").props.ref.current = { click: () => (files.opened += 1) };
    const letGo = field().fieldRef(el) as () => void;
    el.focus();
    settle();
    return {
        view,
        el,
        files,
        selected: () => el.value.slice(el.selectionStart, el.selectionEnd),
        press,
        type: (text: string) => Array.from(text).forEach((key) => press(key)),
        // Words that come with no key: dictated or from the system's emoji (insert), or composed as they are said (compose).
        insert: (text: string) => {
            field().onBeforeInput();
            put(text, "insertText");
            settle();
        },
        compose: (text: string) => {
            field().onCompositionStart();
            put(text, "insertCompositionText");
            settle();
        },
        caretAt: (start: number, end = start) => {
            el.setSelectionRange(start, end);
            settle();
        },
        // The window goes behind another: the field stays the page's focused element, as a browser keeps it.
        leaveWindow: () => {
            field().onBlur();
            settle();
        },
        paste: (clip: Clip) => {
            let prevented = false;
            field().onPaste({
                currentTarget: el,
                clipboardData: dataOf(clip),
                preventDefault: () => {
                    prevented = true;
                },
            });
            if (!prevented && clip.text) {
                put(clip.text, "insertFromPaste");
            }
            settle();
        },
        copy: () => clip("onCopy"),
        cut: () => clip("onCut"),
        // The browser's undo: the text as it was, with what came back selected.
        undo: (text: string, start: number, end: number) => {
            el.value = text;
            el.setSelectionRange(start, end);
            field().onChange({ target: el, nativeEvent: { inputType: "historyUndo" } });
            settle();
        },
        drop: (dropped: File[]) => {
            view.one("composer-box").props.onDrop({
                dataTransfer: dataOf({ files: dropped }),
                preventDefault: () => {},
            });
            settle();
        },
        point: (index: number) => {
            model.attach.pointPicker(index);
            settle();
        },
        choose: (index: number) => {
            view.one((element) => element.props.onChoose != null).props.onChoose(index);
            settle();
        },
        close: () => {
            letGo();
            view.unmount();
        },
    };
}
