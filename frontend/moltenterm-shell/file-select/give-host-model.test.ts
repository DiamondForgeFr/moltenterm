// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the panel's model keeps of the give dialog (FR-FILE-006 AC-13..17, ticket #2899 review): the dialog's window is
// drawn by the panel's view, which a folder change mounts again, so everything the dialog holds is on the model, and the
// answer of a giving that went out is always said. The fake client stands for wavesrv; a call waits on a promise the
// test settles, so nothing waits on a clock.

import { createStore } from "jotai/vanilla";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { I18nModel } from "../i18n/i18n";
import type { GiveClient } from "./give-client";
import { GiveHostModel } from "./give-host-model";
import type { GiveRequest, GiveResponse } from "./give-model";

beforeAll(async () => {
    I18nModel.getInstance().setLanguageSetting("en");
    await I18nModel.getInstance().whenReady();
});

function later<T>() {
    let resolve: (value: T) => void;
    const promise = new Promise<T>((res) => {
        resolve = res;
    });
    return { promise, resolve };
}

const Sent: GiveResponse = { result: "sent", submitted: true, message: "Sent to Albane." };
const Paths = ["/home/sam/atlas/docs/api-notes.md", "/home/sam/atlas/docs/changelog.md"];
const Choice = {
    blockId: "agent-1",
    pin: { agent: "claude", started: 1700, sessionid: "session-albane" },
    name: "Albane",
};

function make(give: GiveClient["give"] = vi.fn().mockResolvedValue(Sent), held: () => boolean = () => false) {
    const client: GiveClient = { check: vi.fn(), give };
    const store = createStore();
    const notify = vi.fn();
    const model = new GiveHostModel("panel-1", { store, loadClient: async () => client, notify, held });
    return { model, client, store, give, notify };
}

function written(model: GiveHostModel, instruction = "Compare these") {
    model.patch({ instruction, chosenId: Choice.blockId });
}

describe("opening the dialog", () => {
    it("opens it empty over the files it is given: no words, no agent, nothing sent", () => {
        const { model, give } = make();
        void model.open(Paths, "");
        expect(model.draft).toMatchObject({
            panelBlockId: "panel-1",
            paths: Paths,
            conn: "",
            instruction: "",
            chosenId: null,
            open: false,
            sending: false,
            refusal: null,
            typed: null,
            sent: null,
        });
        expect(give).not.toHaveBeenCalled();
    });

    it("holds the developer's words and choice itself, so a window drawn again gives them back", () => {
        const { model } = make();
        void model.open(Paths, "");
        written(model, "Compare these docs");
        model.patch({ open: true });
        expect(model.draft).toMatchObject({
            paths: Paths,
            instruction: "Compare these docs",
            chosenId: "agent-1",
            open: true,
        });
    });

    it("does not open a second dialog over the first, and keeps the first one's files", () => {
        const { model } = make();
        void model.open(Paths, "");
        void model.open(["/home/sam/other.md"], "");
        expect(model.draft.paths).toEqual(Paths);
    });

    // The panel does one thing at a time: a question, a run or a report of Move to trash holds it, and its own request
    // is not queued behind that either. A menu line of a selected row can still ask while a run goes on.
    it("opens nothing while another action holds the panel, and settles at once so no action waits on it", async () => {
        let holding = true;
        const { model } = make(undefined, () => holding);
        const answer = await model.open(Paths, "");
        expect(answer).toBeUndefined();
        expect(model.draft).toBeNull();
        holding = false;
        void model.open(Paths, "");
        expect(model.draft).toMatchObject({ paths: Paths });
    });
});

describe("the answer of a giving", () => {
    it("closes the dialog and says it on the bar that asked, when that bar is still there", async () => {
        const { model } = make();
        const done = model.open(Paths, "", () => true);
        written(model);
        await model.send(Choice);
        expect(model.draft).toBeNull();
        expect(await done).toEqual({ done: "Given to Albane" });
    });

    it("says it in the dialog itself when the bar that asked is gone, and keeps the dialog open", async () => {
        const { model } = make();
        let barThere = true;
        const done = model.open(Paths, "", () => barThere);
        written(model);
        barThere = false;
        await model.send(Choice);
        expect(model.draft).toMatchObject({ sending: false, sent: { text: "Given to Albane", name: "Albane" } });
        expect(model.draft.instruction).toBe("Compare these");
        expect(model.draft.paths).toEqual(Paths);
        model.close();
        expect(model.draft).toBeNull();
        expect(await done).toEqual({ done: "Given to Albane" });
    });

    it("keeps the answer when the file is typed without Enter, and says it again on the bar once closed", async () => {
        const { model } = make(
            vi.fn().mockResolvedValue({
                result: "sent",
                message: "Typed in Albane's prompt without Enter: you may have an unsent message there.",
            })
        );
        const done = model.open(Paths, "", () => false);
        written(model);
        await model.send(Choice);
        expect(model.draft.typed).toEqual({
            text: "Typed in Albane's prompt without Enter: you may have an unsent message there.",
            name: "Albane",
        });
        expect(model.draft.sending).toBe(false);
        model.close();
        expect(await done).toEqual({ done: "Typed for Albane" });
    });

    it("says why nothing was typed, keeps what was written and asks wavesrv again", async () => {
        const { model } = make(
            vi.fn().mockResolvedValue({ result: "refused", message: "Hector is working: wait for its turn to end." })
        );
        void model.open(Paths, "");
        written(model);
        await model.send(Choice);
        expect(model.draft).toMatchObject({
            sending: false,
            refusal: { text: "Hector is working: wait for its turn to end." },
            instruction: "Compare these",
            chosenId: "agent-1",
            round: 1,
        });
    });

    it("asks to choose again when another agent took the pane, never offering the next Send to it", async () => {
        const { model } = make(
            vi.fn().mockResolvedValue({
                result: "refused",
                code: "changed",
                message: "The agent in this panel is not the one the dialog showed.",
            })
        );
        void model.open(Paths, "");
        written(model);
        await model.send(Choice);
        expect(model.draft.chosenId).toBeNull();
        expect(model.draft.refusal.text).toContain("not the one the dialog showed");
        expect(model.draft.instruction).toBe("Compare these");
    });

    it("is a refusal, with the failure's own words, when the call fails or the client cannot be loaded", async () => {
        const failing = make(vi.fn().mockRejectedValue(new Error("the route is not there")));
        void failing.model.open(Paths, "");
        written(failing.model);
        await failing.model.send(Choice);
        expect(failing.model.draft.refusal.text).toBe("the route is not there");

        const store = createStore();
        const unloadable = new GiveHostModel("panel-1", {
            store,
            loadClient: async () => {
                throw new Error("the chunk is not there");
            },
        });
        void unloadable.open(Paths, "");
        written(unloadable);
        await unloadable.send(Choice);
        expect(unloadable.draft.refusal.text).toBe("the chunk is not there");
        expect(unloadable.draft.sending).toBe(false);
    });
});

describe("what is asked of wavesrv", () => {
    it("names the agent the dialog showed: its provider, its run and its session", async () => {
        const { model, give } = make();
        void model.open(Paths, "build-box");
        written(model, "Compare these");
        await model.send(Choice);
        const req: GiveRequest = vi.mocked(give).mock.calls[0][0];
        expect(req).toEqual({
            panelblockid: "panel-1",
            agentblockid: "agent-1",
            instruction: "Compare these",
            paths: Paths,
            conn: "build-box",
            agent: "claude",
            started: 1700,
            sessionid: "session-albane",
        });
    });
});

describe("one giving", () => {
    it("asks once when Send is pressed twice while it runs, and the dialog cannot be left meanwhile", async () => {
        const pending = later<GiveResponse>();
        const { model, give } = make(vi.fn().mockReturnValue(pending.promise));
        const done = model.open(Paths, "", () => true);
        written(model);
        const first = model.send(Choice);
        expect(model.draft.sending).toBe(true);
        const second = model.send(Choice);
        model.close();
        expect(model.draft).not.toBeNull();
        pending.resolve(Sent);
        await Promise.all([first, second]);
        expect(give).toHaveBeenCalledTimes(1);
        expect(await done).toEqual({ done: "Given to Albane" });
    });

    it("asks no more once something was typed, whether it was submitted or not", async () => {
        const { model, give } = make(vi.fn().mockResolvedValue({ result: "sent", message: "Typed." }));
        void model.open(Paths, "", () => true);
        written(model);
        await model.send(Choice);
        await model.send(Choice);
        expect(give).toHaveBeenCalledTimes(1);
        expect(model.draft.typed).not.toBeNull();
    });

    it("may ask again after a refusal, which typed nothing", async () => {
        const give = vi
            .fn()
            .mockResolvedValueOnce({ result: "refused", message: "Albane is working." })
            .mockResolvedValueOnce(Sent);
        const { model } = make(give);
        const done = model.open(Paths, "", () => true);
        written(model);
        await model.send(Choice);
        expect(model.draft.refusal.text).toBe("Albane is working.");
        await model.send(Choice);
        expect(give).toHaveBeenCalledTimes(2);
        expect(await done).toEqual({ done: "Given to Albane" });
    });
});

describe("leaving", () => {
    it("closes without giving, nothing typed, and says nothing on the bar", async () => {
        const { model, give } = make();
        const done = model.open(Paths, "");
        written(model);
        model.close();
        expect(model.draft).toBeNull();
        expect(await done).toBeUndefined();
        expect(give).not.toHaveBeenCalled();
    });

    it("lets the panel's end close it: its promise is settled, never left waiting", async () => {
        const { model } = make();
        const done = model.open(Paths, "");
        model.dispose();
        expect(model.draft).toBeNull();
        expect(await done).toBeUndefined();
    });

    it("opens again afterwards over its own new files", async () => {
        const { model } = make();
        void model.open(Paths, "");
        model.close();
        void model.open(["/home/sam/other.md"], "");
        expect(model.draft.paths).toEqual(["/home/sam/other.md"]);
        expect(model.draft.instruction).toBe("");
    });
});

// The panel is closed (Cmd+W is a global key, run while the dialog is open) while wavesrv types: nothing of the panel is
// left to say what came of it, so the app's own notice does, except for a plain success.
describe("a giving whose panel was closed before wavesrv answered", () => {
    async function closedWhileSending(response: GiveResponse | Error) {
        const pending = later<GiveResponse>();
        const give = vi.fn().mockReturnValue(pending.promise);
        const made = make(give);
        const done = made.model.open(Paths, "", () => false);
        written(made.model);
        const sending = made.model.send(Choice);
        await vi.waitFor(() => expect(give).toHaveBeenCalledTimes(1));
        made.model.dispose();
        expect(await done).toBeUndefined();
        if (response instanceof Error) {
            pending.resolve(Promise.reject(response) as unknown as GiveResponse);
        } else {
            pending.resolve(response);
        }
        await sending;
        return made;
    }

    it("tells a message left in the prompt without Enter, with wavesrv's own sentence", async () => {
        const text = "Typed in Albane's prompt without Enter: it started a turn while the message was on its way.";
        const { notify } = await closedWhileSending({ result: "sent", message: text });
        expect(notify).toHaveBeenCalledTimes(1);
        expect(notify).toHaveBeenCalledWith({ kind: "warning", title: "Typed for Albane, not sent", message: text });
    });

    it("tells a refusal", async () => {
        const text = "Albane is working: wait for its turn to end.";
        const { notify } = await closedWhileSending({ result: "refused", message: text });
        expect(notify).toHaveBeenCalledTimes(1);
        expect(notify).toHaveBeenCalledWith({ kind: "error", title: "Nothing was sent to Albane", message: text });
    });

    it("tells a failure of the call as a refusal, with the failure's own words", async () => {
        const { notify } = await closedWhileSending(new Error("the route is not there"));
        expect(notify).toHaveBeenCalledTimes(1);
        expect(notify.mock.calls[0][0]).toMatchObject({ kind: "error", title: "Nothing was sent to Albane" });
        expect(notify.mock.calls[0][0].message).toContain("the route is not there");
    });

    it("stays silent for a plain success, as the bar does", async () => {
        const { notify } = await closedWhileSending(Sent);
        expect(notify).not.toHaveBeenCalled();
    });

    it("says nothing while the dialog is there to say it", async () => {
        const { model, notify } = make(vi.fn().mockResolvedValue({ result: "sent", message: "Typed." }));
        void model.open(Paths, "", () => true);
        written(model);
        await model.send(Choice);
        expect(model.draft.typed).not.toBeNull();
        expect(notify).not.toHaveBeenCalled();
    });

    it("never hands its answer to a dialog opened over the same model since", async () => {
        const pending = later<GiveResponse>();
        const give = vi.fn().mockReturnValue(pending.promise);
        const { model, notify } = make(give);
        void model.open(Paths, "", () => false);
        written(model);
        const sending = model.send(Choice);
        await vi.waitFor(() => expect(give).toHaveBeenCalledTimes(1));
        model.dispose();
        void model.open(["/home/sam/other.md"], "", () => true);
        pending.resolve({ result: "refused", message: "Albane is working: wait for its turn to end." });
        await sending;
        expect(model.draft).toMatchObject({
            paths: ["/home/sam/other.md"],
            sending: false,
            refusal: null,
            typed: null,
        });
        expect(notify).toHaveBeenCalledTimes(1);
    });
});
