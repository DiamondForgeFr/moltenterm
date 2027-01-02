// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the message field adds to a message besides its words (FR-CONV-003, #3070, #3159, #842): the images of the draft and the
// agents it names, each one a mark in its text (composer-marks.ts), the project's files an "@" names after the agents, and what
// a "/" gives: an image, a captured page, the agent's commands. It lives in the window's memory with the field's model, so that
// a switch to the terminal, a question, a permission request and an unmounted view lose none of it.
//
// An image goes to wavesrv as bytes, which tells the type from them and keeps a copy in MoltenTerm's own cache folder; the window
// holds only the id it gets back and a picture made from the bytes it already has, never a path. The text says which images the
// message holds and in what order: a mark that is deleted takes its image out, and one that comes back (undo, or a cut and a
// paste in the field) brings it back, since its copy stays until the message leaves or the room is needed. A copy is taken away
// then, when the session shows the message that held it, and when the terminal closes (wavesrv does the last itself). The lists
// of files and of commands are read from wavesrv for the agent's own folder. What reads, stages or captures is called from a
// key, a paste, a drop or a click of the writer (composer-guard.test.ts): the methods named ...FromGesture.
//
// An agent's mark stands for the agent, not for its name (composer-agents.ts): it is followed as long as the draft names it, so
// that a change of name reaches the message, and an agent that left is seen before it does.

import { globalStore } from "@/app/store/jotaiStore";
import { arrayToBase64, base64ToArray } from "@/util/util";
import { Atom, atom, PrimitiveAtom } from "jotai";
import { t } from "../../i18n/i18n";
import type { ServerText } from "../../i18n/server-text";
import {
    markForAgent,
    mentionNow,
    mentionWords,
    namedFirst,
    NoAgents,
    readsAsPath,
    visibleAgents,
    type HeldMention,
    type Mention,
    type MentionAgent,
    type MentionAgents,
} from "./composer-agents";
import {
    agentMarksOf,
    isMark,
    keepMarks,
    MarkCount,
    markOf,
    marksOf,
    marksToInsert,
    placeOfMark,
} from "./composer-marks";
import {
    AddEntry,
    PickerKind,
    replacementOf,
    serverQueryOf,
    startIndexOf,
    Token,
    tokenAt,
    visibleAdds,
    visibleCommands,
    visibleFiles,
    wordEnd,
} from "./composer-picker";
import {
    FilesResult,
    ImageBytes,
    MaxHeldImages,
    MaxImageBytes,
    MaxImages,
    MentionFile,
    SlashCommandInfo,
    SlashResult,
    StageResult,
} from "./composer-types";
import { imageKey, isKeptKey, type SharedImage } from "./shared-draft";

// An image of the draft: the mark that stands for it in the text, wavesrv's id of its copy ("" while the copy is being made; the
// number of one that only the agent's prompt holds, imageKey in shared-draft.ts), the type it told from the bytes, and the address
// of the picture made here from them ("" until then).
export type DraftImage = {
    mark: string;
    id: string;
    mime: string;
    bytes: number;
    width?: number;
    height?: number;
    // Of the file itself as soon as it is added, "" for one whose type says nothing, until wavesrv told it.
    url: string;
    // The base64 text of the bytes, once wavesrv keeps them: what shows the image when the session's record of its message comes
    // (sent-pictures.ts).
    data?: string;
    // The page it is the picture of, for an image the writer captured, and the name of the file they chose or dropped: said in
    // the preview, never sent anywhere.
    page?: string;
    name?: string;
    // No picture of it can be shown: it was pasted in the agent's terminal, or its copy is gone.
    gone?: boolean;
    // Why the agent did not take it when MoltenTerm laid it in its prompt (shared-draft.ts), "" or none for an image that is fine.
    refused?: string;
};

export type PageCapture = { blob: Blob; name?: string } | { reason: "nopage" | "failed" };

export type AttachDeps = {
    stage: (data: string) => Promise<StageResult>;
    drop: (ids: string[]) => Promise<void>;
    // The bytes of a copy, for an image of the draft that another window added, or this one before it was opened again.
    readImage?: (id: string) => Promise<ImageBytes>;
    listFiles: (query: string) => Promise<FilesResult>;
    listCommands: () => Promise<SlashResult>;
    // The picture of the page the browser panel shows, as an image the writer asked for.
    capturePage: () => Promise<PageCapture>;
    // The agents that run in MoltenTerm: followed only while a list shows them or the draft names one. None without it.
    agents?: Atom<MentionAgents>;
    // How wide the field draws the name of an agent in its mark, 0 when nothing can tell.
    measure?: (label: string) => number;
};

const NoAgentsAtom: Atom<MentionAgents> = atom(NoAgents);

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
    // How many images the message holds, for a problem of their number.
    images?: number;
};

export type PickerEntry = MentionFile | SlashCommandInfo | AddEntry | MentionAgent;

export type PickerState = {
    kind: PickerKind;
    token: Token;
    // Of what wavesrv is asked for: the files, or the commands. The agents are the window's own, there at once.
    status: "loading" | "ready" | "refused";
    agents?: MentionAgents;
    files: MentionFile[];
    commands: SlashCommandInfo[];
    truncated: boolean;
    index: number;
    // The writer moved the highlight: a list that is filled meanwhile leaves it where it is.
    moved?: boolean;
    problem?: { message: string; messagetext?: ServerText };
};

// What a choice in a list asks of the view, which holds the gesture: the word was written, or the writer wants an image or a
// captured page.
export type Chosen = "" | "word" | AddEntry["add"];

// Where the caret goes once the field shows the text a choice made.
// quiet: the keyboard stays where it is.
export type CaretRequest = { pos: number; text: string; quiet?: boolean };

// The field on the screen, which writes as typing does, so that its undo has every step.
export type FieldEditor = {
    selection: () => { start: number; end: number };
    holdsKeyboard: () => boolean;
    // Takes the keyboard. False when it could not write: the draft is written instead.
    splice: (from: number, to: number, text: string) => boolean;
};

export type AttachHost = {
    deps: AttachDeps;
    draftAtom: Atom<string>;
    writeDraft: (text: string) => void;
    say: (said: AttachSaid) => void;
    // The images of the messages on their way: their copies are still kept, and their marks may come back with a refusal.
    elsewhere: () => DraftImage[];
};

export function visibleOf(picker: PickerState): PickerEntry[] {
    if (picker == null) {
        return [];
    }
    const query = picker.token.query;
    if (picker.kind === "files") {
        const agents = visibleAgents(picker.agents?.agents ?? [], query);
        const files = visibleFiles(picker.files, query);
        return readsAsPath(query) ? [...files, ...agents] : [...agents, ...files];
    }
    return [...visibleAdds(query, t), ...visibleCommands(picker.commands, query)];
}

export function choosable(entry: PickerEntry): boolean {
    return "path" in entry ? !entry.reason : true;
}

// What tells one row from another, in its list.
export function entryKey(entry: PickerEntry): string {
    if ("blockid" in entry) {
        return `agent:${entry.blockid}`;
    }
    if ("path" in entry) {
        return `file:${entry.path}`;
    }
    return "add" in entry ? `add:${entry.add}` : `command:${entry.name}`;
}

// The types whose picture is shown before wavesrv told the type from the bytes: those it takes.
const ShownAtOnce = ["image/png", "image/jpeg", "image/gif", "image/webp"];

// The name a browser gives a picture that never was a file: it says nothing to the writer.
const PastedName = "image.png";

function nameOf(file: Blob): string {
    const name = "name" in file ? (file as File).name : "";
    return name === PastedName ? "" : name;
}

export class AttachModel {
    host: AttachHost;
    // Every image the field knows, in the order they were added: those of the text, and those taken out of it that may come back.
    heldAtom = atom([] as DraftImage[]) as PrimitiveAtom<DraftImage[]>;
    // The images of the message, in the order of their marks.
    imagesAtom: Atom<DraftImage[]>;
    // Every agent the field named since it is there, with its mark: one that was taken out of the text may come back (undo, a
    // refusal), and a mark never means another agent than the one it was given to.
    private namedAtom = atom([] as HeldMention[]) as PrimitiveAtom<HeldMention[]>;
    // The agents the message names, as they are now, in the order of the text.
    mentionsAtom: Atom<Mention[]>;
    // The mark of the image shown full size, "" for none.
    viewerAtom = atom("") as PrimitiveAtom<string>;
    pickerAtom = atom(null as PickerState) as PrimitiveAtom<PickerState>;
    caretAtom = atom(null as CaretRequest) as PrimitiveAtom<CaretRequest>;
    private caretLeft: { text: string; pos: number } = null;
    private caretShown = 0;
    private wrote = false;
    private editor: FieldEditor = null;
    private sequence = 0;
    // Copies are made one after the other, so that a refusal is said for the image it is about.
    private chain: Promise<void> = Promise.resolve();
    private disposed = false;
    // The word whose list the writer closed with Escape: it does not open again until they are in another word.
    private closedWord: { kind: PickerKind; from: number } = null;
    private filesFlight = false;
    private filesWanted: string = null;
    private filesAsking: string = null;
    private filesLoadedFor: string = null;
    private composing = false;
    private agentsAtom: Atom<MentionAgents>;
    private unfollowAgents: () => void = null;

    constructor(host: AttachHost) {
        this.host = host;
        this.agentsAtom = host.deps.agents ?? NoAgentsAtom;
        this.mentionsAtom = atom((get) => {
            const marks = [...new Set(agentMarksOf(get(host.draftAtom)))];
            if (marks.length === 0) {
                return [];
            }
            const now = get(this.agentsAtom);
            const named = get(this.namedAtom);
            return marks
                .map((mark) => named.find((held) => held.mark === mark))
                .filter((held) => held != null)
                .map((held) => mentionNow(held, now));
        });
        this.imagesAtom = atom((get) => {
            const held = get(this.heldAtom);
            return [...new Set(marksOf(get(host.draftAtom)))]
                .map((mark) => held.find((image) => image.mark === mark))
                .filter((image) => image != null);
        });
    }

    private read<T>(a: Atom<T>): T {
        return globalStore.get(a);
    }

    private write<T>(a: PrimitiveAtom<T>, value: T) {
        if (!this.disposed) {
            globalStore.set(a, value);
        }
    }

    private draft(): string {
        return this.read(this.host.draftAtom);
    }

    // The field is on the screen until the returned function is called.
    holdEditor(editor: FieldEditor): () => void {
        this.editor = editor;
        return () => {
            if (this.editor === editor) {
                this.editor = null;
                this.composing = false;
            }
        };
    }

    // Where the caret goes in a field that comes on the screen: where the writer left it in the same text, or after the text.
    caretOnShow(text: string): number {
        this.caretShown = this.caretLeft?.text === text ? this.caretLeft.pos : text.length;
        this.wrote = false;
        return this.caretShown;
    }

    leavesCaret(text: string, pos: number) {
        this.caretLeft = { text, pos };
    }

    // The writer changed the text: the caret is theirs from now on.
    writes() {
        this.wrote = true;
    }

    // The terminal shows something else: the words that come next may be the prompt's.
    switched() {
        this.caretShown = this.editor?.selection().end ?? 0;
        this.wrote = false;
    }

    // An input method is at work in the field: what is written over it then would break the word.
    setComposing(composing: boolean) {
        this.composing = composing;
    }

    // The draft that changed elsewhere (shared-draft.ts) cannot be shown yet.
    busy(): boolean {
        return this.composing || this.keeping();
    }

    images(): DraftImage[] {
        return this.read(this.imagesAtom);
    }

    // The id of the image of each mark of a text: one that the prompt names twice is there twice.
    idsIn(text: string): string[] {
        return marksOf(text)
            .map((mark) => this.imageOf(mark)?.id)
            .filter((id) => id != null);
    }

    // The image a mark stands for, null for none.
    imageOf(mark: string): DraftImage {
        return this.read(this.heldAtom).find((image) => image.mark === mark) ?? null;
    }

    // The mark of an image of the terminal's draft. One the field does not know yet is another window's, or the prompt's.
    markOfShared(shared: SharedImage): string {
        const id = imageKey(shared);
        const known = this.read(this.heldAtom).find((image) => image.id === id);
        if (known != null) {
            this.setRefused(known.mark, shared.refused);
            return known.mark;
        }
        const image = this.imageOfShared(shared);
        this.write(this.heldAtom, [...this.read(this.heldAtom), image]);
        if (isKeptKey(id)) {
            void this.readPicture(image);
        }
        return image.mark;
    }

    private imageOfShared(shared: SharedImage): DraftImage {
        const id = imageKey(shared);
        return {
            mark: this.nextMark(),
            id,
            mime: shared.mime ?? "",
            bytes: shared.bytes ?? 0,
            width: shared.width,
            height: shared.height,
            url: "",
            ...(shared.page ? { page: shared.page } : {}),
            ...(shared.name ? { name: shared.name } : {}),
            ...(isKeptKey(id) ? {} : { gone: true }),
            ...(shared.refused ? { refused: shared.refused } : {}),
        };
    }

    // An image of a message that waits, and that this window did not write: it is no image of the field. shows: what draws it, once
    // its bytes are read.
    pictureOf(shared: SharedImage, shows: (drawn: Partial<DraftImage>) => void): DraftImage {
        const image = this.imageOfShared(shared);
        if (isKeptKey(image.id)) {
            void this.picture(image.id).then((drawn) => {
                if (!this.disposed) {
                    shows(drawn);
                }
            });
        }
        return image;
    }

    setRefused(mark: string, refused = "") {
        if ((this.imageOf(mark)?.refused ?? "") === refused) {
            return;
        }
        this.write(
            this.heldAtom,
            this.read(this.heldAtom).map((image) => (image.mark === mark ? { ...image, refused } : image))
        );
    }

    private async picture(id: string): Promise<Partial<DraftImage>> {
        let got: ImageBytes = null;
        try {
            got = await this.host.deps.readImage?.(id);
        } catch (e) {
            console.error("conversation image", e);
        }
        return got?.data
            ? {
                  url: URL.createObjectURL(new Blob([new Uint8Array(base64ToArray(got.data))], { type: got.mime })),
                  mime: got.mime,
                  data: got.data,
              }
            : { gone: true };
    }

    private async readPicture({ mark, id }: DraftImage) {
        const shows = await this.picture(id);
        if (this.disposed || this.imageOf(mark)?.id !== id) {
            if (shows.url) {
                URL.revokeObjectURL(shows.url);
            }
            return;
        }
        this.write(
            this.heldAtom,
            this.read(this.heldAtom).map((image) => (image.mark === mark ? { ...image, ...shows } : image))
        );
    }

    // The draft changed elsewhere: the field shows it, and the caret stays with the words it was in. A writer who did nothing in the
    // field since it came on the screen goes on after the text.
    writeShared(from: number, to: number, text: string) {
        const before = this.draft();
        const wasEmpty = before === "";
        const caret = this.editor?.holdsKeyboard() ? this.editor.selection().end : null;
        this.splice(from, to, text, true);
        if (caret == null || (!this.wrote && (caret === this.caretShown || caret === before.length))) {
            const now = this.draft();
            this.write(this.caretAtom, { pos: now.length, text: now, ...(caret == null ? { quiet: true } : {}) });
            return;
        }
        let pos = from + text.length;
        if (caret <= from && !wasEmpty) {
            pos = caret;
        } else if (caret > to) {
            pos = caret + text.length - (to - from);
        }
        this.write(this.caretAtom, { pos, text: this.draft() });
    }

    // An image is still being kept: the message waits for it, since it would leave without it.
    keeping(): boolean {
        return this.images().some((image) => image.id === "");
    }

    // The agents the message names, as they are now.
    mentions(): Mention[] {
        return this.read(this.mentionsAtom);
    }

    // How a message or a copy of it calls the agent of a mark: by the name it has now.
    wordsOfAgent(mark: string): string {
        return mentionWords(this.mentions().find((mention) => mention.mark === mark)?.agent);
    }

    // A text as the field may show it: with the marks of the images it knows, once each, and of the agents it named. An image that
    // only the agent's prompt holds is named there as often as the writer pasted its mark.
    known(text: string): string {
        const images = this.read(this.heldAtom);
        const held = new Set([...images, ...this.read(this.namedAtom)].map((one) => one.mark));
        const often = new Set(images.filter((one) => one.id !== "" && !isKeptKey(one.id)).map((one) => one.mark));
        return keepMarks(
            text,
            (mark) => held.has(mark),
            (mark) => often.has(mark)
        );
    }

    // Writes in the draft, by the field when it is on the screen. late: the answer to a gesture that is over, which never takes
    // the keyboard back from where the writer went meanwhile.
    private splice(from: number, to: number, text: string, late = false) {
        if ((!late || this.editor?.holdsKeyboard()) && this.editor?.splice(from, to, text)) {
            return;
        }
        const draft = this.draft();
        const next = draft.slice(0, from) + text + draft.slice(to);
        this.host.writeDraft(next);
        if (!late) {
            this.write(this.caretAtom, { pos: from + text.length, text: next });
        }
    }

    private nextMark(): string {
        const used = new Set([...this.read(this.heldAtom), ...this.host.elsewhere()].map((image) => image.mark));
        for (let i = 0; i < MarkCount; i++) {
            const mark = markOf(this.sequence++);
            if (!used.has(mark)) {
                return mark;
            }
        }
        return markOf(this.sequence++);
    }

    private room(): number {
        return Math.max(0, MaxImages - this.images().length);
    }

    private sayTooMany() {
        this.host.say({
            reason: "imagetoomany",
            message: `A message holds ${MaxImages} images at most.`,
            localKey: "conversation.composer.imageTooMany",
            images: this.images().length,
        });
    }

    // The writer pasted, dropped or chose images: each one is a mark where they are writing, and wavesrv keeps a copy of it and
    // gives its id.
    addImagesFromGesture(files: Blob[]) {
        // Only what says it is another kind is turned away here, so that a file with no type is judged by its bytes by wavesrv,
        // which tells the type from them whatever the name or the declared type says.
        const given = files.filter((f) => f != null);
        const wanted = given.filter((f) => f.type === "" || f.type.startsWith("image/"));
        const small = wanted.filter((f) => f.size <= MaxImageBytes);
        const allowed = small.slice(0, this.room());
        // Written before anything is said: what is said about the last try goes when the text changes.
        this.addMarks(allowed.map((file) => ({ file, name: nameOf(file) })));
        if (wanted.length < given.length) {
            this.host.say({
                reason: "imageonly",
                message: "Only images can be added here.",
                localKey: "conversation.composer.imageOnly",
            });
        }
        if (small.length < wanted.length) {
            this.host.say({
                reason: "toolarge",
                message: "This image is larger than 6 MB: choose a smaller one.",
                localKey: "conversation.composer.imageTooLarge",
            });
        }
        if (allowed.length < small.length) {
            this.sayTooMany();
        }
    }

    // The writer chose "Capture a page": the browser panel's page, as an image.
    async capturePageFromGesture() {
        if (this.room() === 0) {
            this.sayTooMany();
            return;
        }
        let got: PageCapture = null;
        try {
            got = await this.host.deps.capturePage();
        } catch (e) {
            console.error("conversation capture", e);
        }
        if (this.disposed) {
            return;
        }
        if (got != null && "blob" in got) {
            if (this.room() === 0) {
                this.sayTooMany();
                return;
            }
            this.addMarks([{ file: got.blob, page: got.name }], true);
            return;
        }
        const none = got != null && "reason" in got && got.reason === "nopage";
        this.host.say({
            reason: "capture",
            message: "The page could not be captured.",
            localKey: none ? "conversation.composer.captureNone" : "conversation.composer.captureFailed",
        });
    }

    private addMarks(added: { file: Blob; name?: string; page?: string }[], late = false) {
        if (added.length === 0) {
            return;
        }
        const images = added.map(({ file, name, page }) => {
            const image: DraftImage = {
                mark: this.nextMark(),
                id: "",
                mime: file.type,
                bytes: file.size,
                url: ShownAtOnce.includes(file.type) ? URL.createObjectURL(file) : "",
                ...(page ? { page } : {}),
                ...(name ? { name } : {}),
            };
            this.write(this.heldAtom, [...this.read(this.heldAtom), image]);
            return image;
        });
        const draft = this.draft();
        const { start, end } = this.editor?.selection() ?? { start: draft.length, end: draft.length };
        // Words that are selected give their place, as to a paste. An image never does, and neither does what the writer selected
        // while a page was being captured.
        const from = late || isMark(draft.slice(start, end)) ? end : start;
        const marks = images.map((image) => image.mark);
        this.splice(from, end, marksToInsert(marks, draft.slice(end)), late);
        images.forEach((image, i) => {
            this.chain = this.chain.then(() => this.keepImage(image.mark, added[i].file));
        });
    }

    // wavesrv keeps a few copies for a terminal: the images that were taken out of the text give their room first, the oldest
    // before.
    private makeRoom() {
        for (;;) {
            const held = this.read(this.heldAtom).filter((image) => isKeptKey(image.id));
            if (held.length + this.host.elsewhere().length < MaxHeldImages) {
                return;
            }
            const inText = new Set(marksOf(this.draft()));
            const out = held.find((image) => !inText.has(image.mark));
            if (out == null) {
                return;
            }
            this.forget(out.mark);
            this.dropCopies([out]);
        }
    }

    private forget(mark: string) {
        const gone = this.read(this.heldAtom).find((image) => image.mark === mark);
        if (gone != null && gone.url !== "") {
            URL.revokeObjectURL(gone.url);
        }
        this.write(
            this.heldAtom,
            this.read(this.heldAtom).filter((image) => image.mark !== mark)
        );
        if (this.read(this.viewerAtom) === mark) {
            this.write(this.viewerAtom, "");
        }
    }

    private async keepImage(mark: string, file: Blob) {
        let bytes: ArrayBuffer = null;
        let data = "";
        let result: StageResult = null;
        this.makeRoom();
        try {
            bytes = await file.arrayBuffer();
            data = arrayToBase64(new Uint8Array(bytes));
            result = await this.host.deps.stage(data);
        } catch (e) {
            console.error("conversation image", e);
        }
        if (result == null || result.result !== "staged" || !result.id) {
            if (!this.disposed) {
                this.takeMarkOut(mark);
                this.sayStageRefusal(result);
            }
            return;
        }
        const waiting = this.read(this.heldAtom).find((image) => image.mark === mark);
        if (this.disposed || waiting == null) {
            void this.host.deps.drop([result.id]).catch(() => {});
            return;
        }
        const kept: Partial<DraftImage> = {
            id: result.id,
            mime: result.mime ?? "",
            bytes: result.bytes ?? file.size,
            width: result.width,
            height: result.height,
            url: waiting.url || URL.createObjectURL(new Blob([bytes], { type: result.mime })),
            data,
        };
        this.write(
            this.heldAtom,
            this.read(this.heldAtom).map((image) => (image.mark === mark ? { ...image, ...kept } : image))
        );
    }

    // The image was refused: its mark goes, with the space that was typed after it, and the caret stays with the words it was in.
    private takeMarkOut(mark: string) {
        const at = placeOfMark(this.draft(), mark);
        if (at != null) {
            const caret = this.editor?.holdsKeyboard() ? this.editor.selection().end : null;
            this.splice(at.from, at.to, "", true);
            if (caret != null) {
                const pos = caret >= at.to ? caret - (at.to - at.from) : Math.min(caret, at.from);
                this.write(this.caretAtom, { pos, text: this.draft() });
            }
        }
        this.forget(mark);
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

    openViewer(mark: string) {
        if (this.images().some((image) => image.mark === mark && image.url !== "")) {
            this.write(this.viewerAtom, mark);
        }
    }

    closeViewer() {
        this.write(this.viewerAtom, "");
    }

    // The images leave the draft with the message that holds them: the copies and pictures stay until the message is settled.
    // Those that were taken out of the text have nothing to come back to.
    takeImages(): DraftImage[] {
        const taken = this.images();
        const left = this.read(this.heldAtom).filter((image) => !taken.includes(image));
        this.write(this.heldAtom, []);
        this.write(this.viewerAtom, "");
        this.release(left);
        return taken;
    }

    // A message that was refused gives its images back: its text, which comes next, holds their marks.
    restoreImages(images: DraftImage[]) {
        const held = this.read(this.heldAtom);
        const back = images.filter((image) => image.id === "" || !held.some((other) => other.id === image.id));
        this.write(this.heldAtom, [...back, ...held]);
    }

    // The copies of these images are no longer needed: the session shows them, or the message left without them.
    release(images: DraftImage[]) {
        for (const image of images) {
            if (image.url !== "") {
                URL.revokeObjectURL(image.url);
            }
        }
        this.dropCopies(images);
    }

    private dropCopies(images: DraftImage[]) {
        const kept = images.filter((image) => isKeptKey(image.id));
        if (kept.length === 0) {
            return;
        }
        void this.host.deps.drop(kept.map((i) => i.id)).catch(() => {});
    }

    private closeWord(): void {
        this.leaveAgents();
        this.write(this.pickerAtom, null);
    }

    private leaveAgents() {
        this.unfollowAgents?.();
        this.unfollowAgents = null;
    }

    // An open list of an "@" shows the agents as they are: one that starts, stops or changes its state does so in it.
    private followAgents() {
        this.leaveAgents();
        this.unfollowAgents = globalStore.sub(this.agentsAtom, () => {
            const picker = this.read(this.pickerAtom);
            const agents = this.read(this.agentsAtom);
            if (picker?.kind === "files" && picker.agents !== agents) {
                this.refill(picker, { agents });
            }
        });
    }

    // The list holds something else than it did. A highlight the writer moved stays on its entry, wherever that one is now.
    private refill(picker: PickerState, patch: Partial<PickerState>) {
        const next = { ...picker, ...patch };
        const chosen = picker.moved === true ? visibleOf(picker)[picker.index] : null;
        const at = chosen == null ? -1 : visibleOf(next).findIndex((entry) => entryKey(entry) === entryKey(chosen));
        this.write(
            this.pickerAtom,
            at >= 0 ? { ...next, index: at } : { ...next, moved: false, index: this.startIndex(next) }
        );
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
        // Inside a message a "/" gives what can be added to it, and nothing else: a word that names none of it is a word.
        if (token.kind === "slash" && token.from > 0 && visibleAdds(token.query, t).length === 0) {
            if (picker != null) {
                this.closeWord();
            }
            return;
        }
        if (picker != null && picker.kind === token.kind && picker.token.from === token.from) {
            const same = picker.token.query === token.query;
            const next = { ...picker, token };
            this.write(this.pickerAtom, same ? next : { ...next, moved: false, index: this.startIndex(next) });
            if (token.kind === "files") {
                this.askFiles(serverQueryOf(token.query));
            }
            return;
        }
        this.openList(token);
    }

    // The row a list opens on: the agent or the command whose name starts with what was typed, else the first row.
    private startIndex(picker: PickerState): number {
        const query = picker.token.query;
        if (picker.kind === "slash") {
            return startIndexOf(visibleOf(picker), query);
        }
        return readsAsPath(query)
            ? 0
            : Math.max(0, namedFirst(visibleAgents(picker.agents?.agents ?? [], query), query));
    }

    private openList(token: Token) {
        const alone = token.kind === "slash" && token.from > 0;
        this.leaveAgents();
        if (token.kind === "files") {
            this.followAgents();
        }
        const opened: PickerState = {
            kind: token.kind,
            token,
            status: alone ? "ready" : "loading",
            agents: token.kind === "files" ? this.read(this.agentsAtom) : undefined,
            files: [],
            commands: [],
            truncated: false,
            index: 0,
        };
        this.write(this.pickerAtom, { ...opened, index: token.kind === "files" ? this.startIndex(opened) : 0 });
        if (token.kind === "files") {
            this.filesLoadedFor = null;
            this.askFiles(serverQueryOf(token.query));
            return;
        }
        if (!alone) {
            void this.askCommands();
        }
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
            this.refill(picker, {
                status: "refused",
                files: [],
                problem: { message: result?.message ?? "", messagetext: result?.messagetext },
            });
            return;
        }
        this.filesLoadedFor = query;
        this.refill(picker, {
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
        if (picker == null || picker.kind !== "slash" || picker.token.from > 0) {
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
        const next: PickerState = { ...picker, status: "ready", commands: result.commands ?? [] };
        this.write(this.pickerAtom, picker.moved === true ? next : { ...next, index: this.startIndex(next) });
    }

    movePicker(delta: number) {
        const picker = this.read(this.pickerAtom);
        const count = visibleOf(picker).length;
        if (picker == null || count === 0) {
            return;
        }
        this.write(this.pickerAtom, { ...picker, moved: true, index: (picker.index + delta + count) % count });
    }

    pointPicker(index: number) {
        const picker = this.read(this.pickerAtom);
        if (picker != null && index >= 0 && index < visibleOf(picker).length) {
            this.write(this.pickerAtom, { ...picker, moved: true, index });
        }
    }

    // The field lost the keyboard, or its message left: the list closes, and opens again for the same word when the writer comes
    // back to it.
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

    // Enter and Tab choose the highlighted entry, except for a command typed out whole: Enter then sends it. Inside a message a
    // word that starts with "/" is most often a path ("the 404 on /image"), and Enter means "send": it adds an image or a page
    // only once the writer went to one in the list.
    pickerTakesEnter(): boolean {
        const picker = this.read(this.pickerAtom);
        const entry = visibleOf(picker)[picker?.index ?? 0];
        if (picker == null || entry == null || !choosable(entry)) {
            return false;
        }
        if (picker.kind === "slash" && picker.token.from > 0 && picker.moved !== true) {
            return false;
        }
        return !("source" in entry && entry.name === `/${picker.token.query}`);
    }

    pickerTakesTab(): boolean {
        const picker = this.read(this.pickerAtom);
        const entry = visibleOf(picker)[picker?.index ?? 0];
        return picker != null && entry != null && choosable(entry);
    }

    // What names an agent in the draft: its mark, or its name in plain words when every mark is taken.
    private nameAgent(agent: MentionAgent): string {
        const named = this.read(this.namedAtom);
        const words = mentionWords(agent);
        const mark = markForAgent(named, agent, this.host.deps.measure?.(words) ?? 0);
        if (mark === "") {
            return words;
        }
        this.write(this.namedAtom, [...named.filter((held) => held.mark !== mark), { mark, agent }]);
        return mark;
    }

    // The writer chose an entry: an agent, a file or a command replaces the word being typed, with a space after it; an image or
    // a page takes the word away, and the view asks for it.
    chooseFromPicker(index?: number): Chosen {
        const picker = this.read(this.pickerAtom);
        const entry = visibleOf(picker)[index ?? picker?.index ?? 0];
        if (picker == null || entry == null || !choosable(entry)) {
            return "";
        }
        const text = this.draft();
        const from = picker.token.from;
        const sign = picker.kind === "files" ? "@" : "/";
        if (text.slice(from, from + 1) !== sign) {
            this.closeWord();
            return "";
        }
        this.closedWord = null;
        if ("add" in entry) {
            this.splice(from, wordEnd(text, from), "");
            this.closeWord();
            return entry.add;
        }
        const word = "blockid" in entry ? this.nameAgent(entry) : "path" in entry ? `@${entry.path}` : entry.name;
        const done = replacementOf(text, from, word);
        this.splice(from, done.to, done.text);
        this.closeWord();
        return "word";
    }

    // The field shows another text than the one typed into it (a mark was taken out): the caret keeps its place in the words.
    putCaret(pos: number) {
        this.write(this.caretAtom, { pos, text: this.draft() });
    }

    clearCaret() {
        this.write(this.caretAtom, null);
    }

    dispose() {
        const held = this.read(this.heldAtom);
        this.leaveAgents();
        globalStore.set(this.heldAtom, []);
        globalStore.set(this.namedAtom, []);
        globalStore.set(this.viewerAtom, "");
        globalStore.set(this.pickerAtom, null);
        globalStore.set(this.caretAtom, null);
        this.disposed = true;
        this.release(held);
    }
}
