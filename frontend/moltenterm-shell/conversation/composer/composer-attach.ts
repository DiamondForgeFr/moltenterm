// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the message field adds to a message besides its words (FR-CONV-003, AC-7 to AC-9, #3070): the images of the draft, the
// project's files an "@" names, and the agent's commands a "/" names. It lives in the window's memory with the field's model, so
// that a switch to the terminal, a question, a permission request and an unmounted view lose none of it.
//
// An image goes to wavesrv as bytes, which tells the type from them and keeps a copy in MoltenTerm's own cache folder; the window
// holds only the id it gets back and a thumbnail made from the bytes it already has, never a path. A copy is taken away when the
// image leaves the draft, when the session shows the message that held it, and when the terminal closes (wavesrv does the last
// itself). The lists of files and of commands are read from wavesrv for the agent's own folder. What reads, stages or captures
// is called from a key, a paste, a drop or a click of the writer (composer-guard.test.ts): the methods named ...FromGesture.

import { globalStore } from "@/app/store/jotaiStore";
import { arrayToBase64 } from "@/util/util";
import { atom, PrimitiveAtom } from "jotai";
import type { ServerText } from "../../i18n/server-text";
import {
    completeToken,
    PickerKind,
    serverQueryOf,
    Token,
    tokenAt,
    visibleCommands,
    visibleFiles,
    withMentionSign,
} from "./composer-picker";
import {
    FilesResult,
    MaxImageBytes,
    MaxImages,
    MentionFile,
    SlashCommandInfo,
    SlashResult,
    StageResult,
} from "./composer-types";

// An image of the draft: wavesrv's id of its copy, the type it told from the bytes, and a thumbnail URL made here from them.
export type DraftImage = {
    id: string;
    mime: string;
    bytes: number;
    width?: number;
    height?: number;
    url: string;
    // The page it is the picture of, for an image the writer captured: said in the thumbnail, never sent anywhere.
    page?: string;
};

// An image whose copy is being made.
export type StagingImage = { key: string };

export type PageCapture = { blob: Blob; name?: string } | { reason: "nopage" | "failed" };

export type AttachDeps = {
    stage: (data: string) => Promise<StageResult>;
    drop: (ids: string[]) => Promise<void>;
    listFiles: (query: string) => Promise<FilesResult>;
    listCommands: () => Promise<SlashResult>;
    // The picture of the page the browser panel shows, as an image the writer asked for.
    capturePage: () => Promise<PageCapture>;
};

const Refused = { result: "refused" as const, reason: "unavailable" };

// What a window without the attachments gives: nothing is staged, listed or captured.
export const NoAttach: AttachDeps = {
    stage: () => Promise.resolve({ result: "refused", reason: "unavailable" }),
    drop: () => Promise.resolve(),
    listFiles: () => Promise.resolve(Refused),
    listCommands: () => Promise.resolve(Refused),
    capturePage: () => Promise.resolve({ reason: "nopage" }),
};

// What a problem of an attachment says: wavesrv's sentence with its code, or a text of the window's own.
export type AttachSaid = {
    reason: string;
    message: string;
    messagetext?: ServerText;
    localKey?: string;
};

export type PickerState = {
    kind: PickerKind;
    token: Token;
    status: "loading" | "ready" | "refused";
    files: MentionFile[];
    commands: SlashCommandInfo[];
    truncated: boolean;
    index: number;
    problem?: { message: string; messagetext?: ServerText };
};

// Where the caret goes once the field shows the text a choice made.
export type CaretRequest = { pos: number; text: string };

export type AttachHost = {
    deps: AttachDeps;
    readDraft: () => string;
    writeDraft: (text: string) => void;
    say: (said: AttachSaid) => void;
};

export function visibleOf(picker: PickerState): (MentionFile | SlashCommandInfo)[] {
    if (picker == null) {
        return [];
    }
    return picker.kind === "files"
        ? visibleFiles(picker.files, picker.token.query)
        : visibleCommands(picker.commands, picker.token.query);
}

export function choosable(entry: MentionFile | SlashCommandInfo): boolean {
    return "path" in entry ? !entry.reason : true;
}

export class AttachModel {
    host: AttachHost;
    imagesAtom = atom([] as DraftImage[]) as PrimitiveAtom<DraftImage[]>;
    stagingAtom = atom([] as StagingImage[]) as PrimitiveAtom<StagingImage[]>;
    // The id of the image shown full size, "" for none.
    viewerAtom = atom("") as PrimitiveAtom<string>;
    pickerAtom = atom(null as PickerState) as PrimitiveAtom<PickerState>;
    caretAtom = atom(null as CaretRequest) as PrimitiveAtom<CaretRequest>;
    private sequence = 0;
    // Images are kept one after the other, so that they stay in the order they were added in.
    private chain: Promise<void> = Promise.resolve();
    private disposed = false;
    // The word whose list the writer closed with Escape: it does not open again until they are in another word.
    private closedWord: { kind: PickerKind; from: number } = null;
    private filesFlight = false;
    private filesWanted: string = null;
    private filesAsking: string = null;
    private filesLoadedFor: string = null;

    constructor(host: AttachHost) {
        this.host = host;
    }

    private read<T>(a: PrimitiveAtom<T>): T {
        return globalStore.get(a);
    }

    private write<T>(a: PrimitiveAtom<T>, value: T) {
        if (!this.disposed) {
            globalStore.set(a, value);
        }
    }

    images(): DraftImage[] {
        return this.read(this.imagesAtom);
    }

    // An image is still being kept: the message waits for it, since it would leave without it.
    keeping(): boolean {
        return this.read(this.stagingAtom).length > 0;
    }

    private room(): number {
        return MaxImages - this.images().length - this.read(this.stagingAtom).length;
    }

    // How many of count images may be added; says so when some may not.
    private reserve(count: number): number {
        const allowed = Math.max(0, Math.min(count, this.room()));
        if (allowed < count) {
            this.host.say({
                reason: "imagetoomany",
                message: `A message holds ${MaxImages} images at most.`,
                localKey: "conversation.composer.imageTooMany",
            });
        }
        return allowed;
    }

    // The writer pasted, dropped or chose images: wavesrv keeps a copy of each and gives its id.
    addImagesFromGesture(files: Blob[]) {
        // Only what says it is another kind is turned away here, so that a file with no type is judged by its bytes by wavesrv,
        // which tells the type from them whatever the name or the declared type says.
        const given = files.filter((f) => f != null);
        const wanted = given.filter((f) => f.type === "" || f.type.startsWith("image/"));
        if (wanted.length < given.length) {
            this.host.say({
                reason: "imageonly",
                message: "Only images can be added here.",
                localKey: "conversation.composer.imageOnly",
            });
        }
        const allowed = this.reserve(wanted.length);
        for (const file of wanted.slice(0, allowed)) {
            if (file.size > MaxImageBytes) {
                this.host.say({
                    reason: "toolarge",
                    message: "This image is larger than 6 MB: choose a smaller one.",
                    localKey: "conversation.composer.imageTooLarge",
                });
                continue;
            }
            this.queueImage(file);
        }
    }

    // The writer chose "Capture a page": the browser panel's page, as an image.
    async capturePageFromGesture() {
        if (this.reserve(1) === 0) {
            return;
        }
        let got: PageCapture = null;
        try {
            got = await this.host.deps.capturePage();
        } catch (e) {
            console.error("conversation capture", e);
        }
        if (got != null && "blob" in got) {
            this.queueImage(got.blob, got.name);
            return;
        }
        const none = got != null && "reason" in got && got.reason === "nopage";
        this.host.say({
            reason: "capture",
            message: "The page could not be captured.",
            localKey: none ? "conversation.composer.captureNone" : "conversation.composer.captureFailed",
        });
    }

    private queueImage(file: Blob, name?: string) {
        this.sequence++;
        const key = `s${this.sequence}`;
        this.write(this.stagingAtom, [...this.read(this.stagingAtom), { key }]);
        this.chain = this.chain.then(() => this.keepImage(key, file, name));
    }

    private async keepImage(key: string, file: Blob, name?: string) {
        let bytes: ArrayBuffer = null;
        let result: StageResult = null;
        try {
            bytes = await file.arrayBuffer();
            result = await this.host.deps.stage(arrayToBase64(new Uint8Array(bytes)));
        } catch (e) {
            console.error("conversation image", e);
        }
        this.write(
            this.stagingAtom,
            this.read(this.stagingAtom).filter((s) => s.key !== key)
        );
        if (result == null || result.result !== "staged" || !result.id) {
            this.sayStageRefusal(result);
            return;
        }
        if (this.disposed) {
            void this.host.deps.drop([result.id]).catch(() => {});
            return;
        }
        const url = URL.createObjectURL(new Blob([bytes], { type: result.mime }));
        this.write(this.imagesAtom, [
            ...this.images(),
            {
                id: result.id,
                mime: result.mime ?? "",
                bytes: result.bytes ?? file.size,
                width: result.width,
                height: result.height,
                url,
                ...(name ? { page: name } : {}),
            },
        ]);
    }

    private sayStageRefusal(result: StageResult) {
        if (result == null) {
            this.host.say({
                reason: "unreachable",
                message: "MoltenTerm could not reach the terminal.",
                localKey: "conversation.composer.unreachable",
            });
            return;
        }
        this.host.say({
            reason: result.reason ?? "refused",
            message: result.message ?? "",
            messagetext: result.messagetext,
        });
    }

    removeImage(id: string) {
        const found = this.images().find((i) => i.id === id);
        if (found == null) {
            return;
        }
        this.write(
            this.imagesAtom,
            this.images().filter((i) => i.id !== id)
        );
        if (this.read(this.viewerAtom) === id) {
            this.write(this.viewerAtom, "");
        }
        this.release([found]);
    }

    openViewer(id: string) {
        if (this.images().some((i) => i.id === id)) {
            this.write(this.viewerAtom, id);
        }
    }

    closeViewer() {
        this.write(this.viewerAtom, "");
    }

    // The images leave the draft with the message that holds them: the copies and thumbnails stay until the message is settled.
    takeImages(): DraftImage[] {
        const taken = this.images();
        this.write(this.imagesAtom, []);
        return taken;
    }

    // A message that was refused gives its images back, before the ones added meanwhile.
    restoreImages(images: DraftImage[]) {
        const merged = [...images, ...this.images()];
        this.write(this.imagesAtom, merged.slice(0, MaxImages));
        this.release(merged.slice(MaxImages));
    }

    // The copies of these images are no longer needed: the session shows them, or the writer took them out.
    release(images: DraftImage[]) {
        if (images.length === 0) {
            return;
        }
        for (const image of images) {
            URL.revokeObjectURL(image.url);
        }
        void this.host.deps.drop(images.map((i) => i.id)).catch(() => {});
    }

    private closeWord(): void {
        this.write(this.pickerAtom, null);
    }

    // The writer typed, or moved the caret: the word at the caret opens, narrows or closes the list of its kind.
    followCaretFromGesture(text: string, caret: number) {
        const token = tokenAt(text, caret);
        const picker = this.read(this.pickerAtom);
        if (token == null) {
            this.closedWord = null;
            if (picker != null) {
                this.closeWord();
            }
            return;
        }
        if (this.closedWord != null && this.closedWord.kind === token.kind && this.closedWord.from === token.from) {
            return;
        }
        this.closedWord = null;
        if (picker != null && picker.kind === token.kind && picker.token.from === token.from) {
            const same = picker.token.query === token.query;
            this.write(this.pickerAtom, { ...picker, token, index: same ? picker.index : 0 });
            if (token.kind === "files") {
                this.askFiles(serverQueryOf(token.query));
            }
            return;
        }
        this.openList(token);
    }

    // The menu's "Project file": an "@" after what is written, and the list of files for it.
    openFilesFromGesture() {
        const done = withMentionSign(this.host.readDraft());
        this.host.writeDraft(done.text);
        this.write(this.caretAtom, { pos: done.text.length, text: done.text });
        this.closedWord = null;
        this.openList(done.token);
    }

    private openList(token: Token) {
        this.write(this.pickerAtom, {
            kind: token.kind,
            token,
            status: "loading",
            files: [],
            commands: [],
            truncated: false,
            index: 0,
        });
        if (token.kind === "files") {
            this.filesLoadedFor = null;
            this.askFiles(serverQueryOf(token.query));
            return;
        }
        void this.askCommands();
    }

    // One question is out at a time, and the newest wins: a list never shows the answer to a word the writer has left.
    private askFiles(query: string) {
        if (this.filesFlight ? query === this.filesAsking : query === this.filesLoadedFor) {
            return;
        }
        this.filesWanted = query;
        if (this.filesFlight) {
            return;
        }
        void this.runFiles();
    }

    private async runFiles() {
        this.filesFlight = true;
        try {
            while (this.filesWanted != null && !this.disposed) {
                const query = this.filesWanted;
                this.filesWanted = null;
                this.filesAsking = query;
                let result: FilesResult = null;
                try {
                    result = await this.host.deps.listFiles(query);
                } catch (e) {
                    console.error("conversation files", e);
                }
                this.applyFiles(query, result);
            }
        } finally {
            this.filesFlight = false;
        }
    }

    private applyFiles(query: string, result: FilesResult) {
        const picker = this.read(this.pickerAtom);
        if (picker == null || picker.kind !== "files") {
            return;
        }
        if (result == null || result.result !== "ok") {
            this.filesLoadedFor = null;
            this.write(this.pickerAtom, {
                ...picker,
                status: "refused",
                files: [],
                problem: { message: result?.message ?? "", messagetext: result?.messagetext },
            });
            return;
        }
        this.filesLoadedFor = query;
        this.write(this.pickerAtom, {
            ...picker,
            status: "ready",
            files: result.files ?? [],
            truncated: result.truncated === true,
            problem: undefined,
        });
    }

    private async askCommands() {
        let result: SlashResult = null;
        try {
            result = await this.host.deps.listCommands();
        } catch (e) {
            console.error("conversation commands", e);
        }
        const picker = this.read(this.pickerAtom);
        if (picker == null || picker.kind !== "slash") {
            return;
        }
        if (result == null || result.result !== "ok") {
            this.write(this.pickerAtom, {
                ...picker,
                status: "refused",
                commands: [],
                problem: { message: result?.message ?? "", messagetext: result?.messagetext },
            });
            return;
        }
        this.write(this.pickerAtom, { ...picker, status: "ready", commands: result.commands ?? [] });
    }

    movePicker(delta: number) {
        const picker = this.read(this.pickerAtom);
        const count = visibleOf(picker).length;
        if (picker == null || count === 0) {
            return;
        }
        this.write(this.pickerAtom, { ...picker, index: (picker.index + delta + count) % count });
    }

    pointPicker(index: number) {
        const picker = this.read(this.pickerAtom);
        if (picker != null && index >= 0 && index < visibleOf(picker).length) {
            this.write(this.pickerAtom, { ...picker, index });
        }
    }

    // The field lost the keyboard: the list closes, and opens again for the same word when the writer comes back to it.
    closePicker() {
        if (this.read(this.pickerAtom) != null) {
            this.closeWord();
        }
    }

    // Escape: the list closes and stays closed for this word.
    dismissPicker() {
        const picker = this.read(this.pickerAtom);
        if (picker == null) {
            return;
        }
        this.closedWord = { kind: picker.kind, from: picker.token.from };
        this.closeWord();
    }

    // Enter and Tab choose the highlighted entry, except for a command typed out whole: Enter then sends it.
    pickerTakesEnter(): boolean {
        const picker = this.read(this.pickerAtom);
        const entry = visibleOf(picker)[picker?.index ?? 0];
        if (picker == null || entry == null || !choosable(entry)) {
            return false;
        }
        return !(picker.kind === "slash" && "name" in entry && entry.name === `/${picker.token.query}`);
    }

    pickerTakesTab(): boolean {
        const picker = this.read(this.pickerAtom);
        const entry = visibleOf(picker)[picker?.index ?? 0];
        return picker != null && entry != null && choosable(entry);
    }

    // The writer chose an entry: its word replaces the one being typed, with a space after it.
    chooseFromPicker(index?: number): boolean {
        const picker = this.read(this.pickerAtom);
        const entry = visibleOf(picker)[index ?? picker?.index ?? 0];
        if (picker == null || entry == null || !choosable(entry)) {
            return false;
        }
        const text = this.host.readDraft();
        const sign = picker.kind === "files" ? "@" : "/";
        if (text.slice(picker.token.from, picker.token.from + 1) !== sign) {
            this.closeWord();
            return false;
        }
        const word = "path" in entry ? `@${entry.path}` : entry.name;
        const done = completeToken(text, { ...picker.token, to: this.wordEnd(text, picker.token.from) }, word);
        this.closedWord = null;
        this.host.writeDraft(done.text);
        this.write(this.caretAtom, { pos: done.caret, text: done.text });
        this.closeWord();
        return true;
    }

    private wordEnd(text: string, from: number): number {
        let to = from;
        while (to < text.length && !/\s/.test(text[to])) {
            to++;
        }
        return to;
    }

    clearCaret() {
        this.write(this.caretAtom, null);
    }

    dispose() {
        const images = this.images();
        globalStore.set(this.imagesAtom, []);
        globalStore.set(this.stagingAtom, []);
        globalStore.set(this.viewerAtom, "");
        globalStore.set(this.pickerAtom, null);
        globalStore.set(this.caretAtom, null);
        this.disposed = true;
        for (const image of images) {
            URL.revokeObjectURL(image.url);
        }
        if (images.length > 0) {
            void this.host.deps.drop(images.map((i) => i.id)).catch(() => {});
        }
    }
}
