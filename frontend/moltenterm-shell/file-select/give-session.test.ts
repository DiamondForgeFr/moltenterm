// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The one giving of a dialog (FR-FILE-006 AC-14, TC-FILE-009): wavesrv is asked to type once, with what the developer
// wrote and the paths, and never with a message of the window's. The fake client stands for wavesrv; a call waits on a
// promise the test settles, so nothing waits on a clock.

import { describe, expect, it, vi } from "vitest";
import type { GiveClient } from "./give-client";
import type { GiveRequest, GiveResponse } from "./give-model";
import { GiveSession } from "./give-session";

function later<T>() {
    let resolve: (value: T) => void;
    let reject: (reason: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function session(give: GiveClient["give"]) {
    const client: GiveClient = { check: vi.fn(), give };
    return new GiveSession(client, "panel-1", ["/home/sam/atlas/a.md", "/home/sam/atlas/b.md"], "");
}

const Sent: GiveResponse = { result: "sent", submitted: true, message: "Typed." };
const Pin = { agent: "claude", started: 1700, sessionid: "session-albane" };

describe("what is asked of wavesrv", () => {
    it("is the instruction as typed, the paths, the panel and the agent it showed, and no message", async () => {
        const give = vi.fn().mockResolvedValue(Sent);
        const s = session(give);
        await s.give("agent-1", Pin, "  Compare these\r\n");
        expect(give).toHaveBeenCalledTimes(1);
        const req: GiveRequest = give.mock.calls[0][0];
        expect(req).toEqual({
            panelblockid: "panel-1",
            agentblockid: "agent-1",
            instruction: "  Compare these\r\n",
            paths: ["/home/sam/atlas/a.md", "/home/sam/atlas/b.md"],
            conn: "",
            agent: "claude",
            started: 1700,
            sessionid: "session-albane",
        });
        expect(Object.keys(req)).not.toContain("message");
        expect(Object.keys(req)).not.toContain("text");
    });
});

describe("one giving", () => {
    it("asks once when pressed twice while it runs", async () => {
        const pending = later<GiveResponse>();
        const give = vi.fn().mockReturnValue(pending.promise);
        const s = session(give);
        const first = s.give("agent-1", Pin, "Compare these");
        const second = s.give("agent-1", Pin, "Compare these");
        expect(await second).toBeNull();
        pending.resolve(Sent);
        expect((await first).kind).toBe("sent");
        expect(give).toHaveBeenCalledTimes(1);
    });

    it("asks no more once a message was typed, whether it was submitted or not", async () => {
        for (const response of [Sent, { result: "sent", message: "Typed without Enter." }]) {
            const give = vi.fn().mockResolvedValue(response);
            const s = session(give);
            await s.give("agent-1", Pin, "Compare these");
            expect(await s.give("agent-1", Pin, "Compare these")).toBeNull();
            expect(give).toHaveBeenCalledTimes(1);
        }
    });

    it("may ask again after a refusal, which typed nothing", async () => {
        const give = vi
            .fn()
            .mockResolvedValueOnce({ result: "refused", message: "Albane is working." })
            .mockResolvedValueOnce(Sent);
        const s = session(give);
        const refused = await s.give("agent-1", Pin, "Compare these");
        expect(refused.kind).toBe("refused");
        expect(refused.text).toBe("Albane is working.");
        expect((await s.give("agent-1", Pin, "Compare these")).kind).toBe("sent");
        expect(give).toHaveBeenCalledTimes(2);
    });
});

describe("what comes back", () => {
    it("is typed, not sent, when wavesrv typed without Enter, with its own sentence", async () => {
        const s = session(
            vi.fn().mockResolvedValue({
                result: "sent",
                message: "Typed in Albane's prompt without Enter: you may have an unsent message there.",
                messagetext: { code: "termupdate.line.typeddraft", vars: { agent: "Albane" } },
            })
        );
        const verdict = await s.give("agent-1", Pin, "Compare these");
        expect(verdict.kind).toBe("typed");
        expect(verdict.text).toBe("Typed in Albane's prompt without Enter: you may have an unsent message there.");
    });

    it("says a refusal in the interface language when its code is known", async () => {
        const s = session(
            vi.fn().mockResolvedValue({
                result: "refused",
                code: "working",
                message: "Hector is working: wait for its turn to end.",
                messagetext: { code: "termupdate.line.working", vars: { agent: "Hector" } },
            })
        );
        const verdict = await s.give("agent-1", Pin, "Compare these");
        expect(verdict.kind).toBe("refused");
        expect(verdict.text).toContain("Hector");
        expect(verdict.text).not.toContain("termupdate.line.working");
    });

    it("is a refusal when the call fails, with the failure's own words, and types nothing", async () => {
        const s = session(vi.fn().mockRejectedValue(new Error("the route is not there")));
        const verdict = await s.give("agent-1", Pin, "Compare these");
        expect(verdict.kind).toBe("refused");
        expect(verdict.text).toBe("the route is not there");
        expect(s.typed).toBe(false);
    });

    it("is a refusal when wavesrv answers nothing", async () => {
        const s = session(vi.fn().mockResolvedValue(null));
        expect((await s.give("agent-1", Pin, "Compare these")).kind).toBe("refused");
        expect(s.typed).toBe(false);
    });
});
