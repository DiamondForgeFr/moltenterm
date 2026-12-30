// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Context block of the companion's preview (#3041) in each of its states, over an invented agent that answers: a switch
// waits for the next start, restarting, summarising and emptying do what they say after a moment.

import { globalStore } from "@/app/store/jotaiStore";
import {
    contextRoom,
    ContextTerminal,
    filesContext,
    fullContext,
    silentContext,
    totalContext,
    unsureContext,
    waitingContext,
    withPart,
} from "../../moltenterm-shell/companion/companion-context-fixture";
import type { ContextPart, ContextView } from "../../moltenterm-shell/companion/companion-context-model";
import { ContextModel, type ContextNote } from "../../moltenterm-shell/companion/companion-context-store";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import { serverText, type ServerText } from "../../moltenterm-shell/i18n/server-text";

const AnswerMs = 1800;

const Views: Record<string, (at: number) => ContextView> = {
    full: fullContext,
    unasked: () => fullContext(0),
    waiting: waitingContext,
    stopped: (at) => ({ ...waitingContext(at), running: false }),
    codex: totalContext,
    kimi: filesContext,
    silent: silentContext,
    untold: () => ({ ...totalContext(), percent: undefined }),
    long: (at) => {
        const view = fullContext(at);
        const more = Array.from(
            { length: 11 },
            (_, i): ContextPart => ({ ...view.skills[2], name: `extra-skill-${i}` })
        );
        return { ...view, skills: [...view.skills, ...more] };
    },
    kept: (at) =>
        withPart(fullContext(at), "browser", {
            wantoff: true,
            kepton: "your organisation's settings keep it on",
            keptontext: { code: "integration.reason.offmanaged" },
        }),
    plugin: (at) => withPart(fullContext(at), "review", { plugin: "code-tools", noswitch: "plugin" }),
    outside: (at) => ({ ...fullContext(at), noswitch: "launcher" }),
    unsure: unsureContext,
    danger: (at) => ({ ...fullContext(at), percent: 93 }),
};

// What wavesrv asks before a restart: what would stop with the agent, or the options it was started with, which the restart
// does not repeat (termupdate/restartloss.go).
const Questions: Record<string, ServerText> = {
    question: { code: "termupdate.restart.services", vars: { agent: "Claude Code", count: "2" } },
    lost: {
        code: "termupdate.restart.both",
        parts: {
            first: {
                code: "termupdate.restart.onlylimits",
                vars: { agent: "Claude Code", options: "--disallowedTools", last: "--permission-mode" },
            },
            then: { code: "termupdate.restart.optionsonly" },
        },
    },
    // The longest one: what stops, what is cleared, and options of which only some can limit the agent.
    lostmore: {
        code: "termupdate.restart.both",
        parts: {
            first: {
                code: "termupdate.restart.both",
                parts: {
                    first: {
                        code: "termupdate.restart.both",
                        parts: {
                            first: {
                                code: "termupdate.restart.servicesdraft",
                                vars: { agent: "Claude Code", count: "2" },
                            },
                            then: {
                                code: "termupdate.restart.options",
                                vars: {
                                    agent: "Claude Code",
                                    options:
                                        "--model, --append-system-prompt, --permission-mode, --add-dir, --disallowedTools",
                                },
                            },
                        },
                    },
                    then: {
                        code: "termupdate.restart.limits",
                        vars: { agent: "Claude Code", options: "--permission-mode, --disallowedTools" },
                    },
                },
            },
            then: { code: "termupdate.restart.optionsonly" },
        },
    },
};

const Notes: Record<string, ContextNote> = {
    restarted: { tone: "success", key: "restarted" },
    compacted: { tone: "success", key: "compacted" },
    cleared: { tone: "success", key: "cleared" },
    noreport: { tone: "info", key: "noreport" },
    refused: { tone: "warning", text: "The agent is working: wait until it is done, then restart it." },
};

function change(model: ContextModel, next: (view: ContextView) => ContextView): ContextView {
    return next(globalStore.get(model.viewAtom));
}

function applied(view: ContextView): ContextView {
    const settle = (parts: ContextPart[]) =>
        (parts ?? []).map((p) => (p.waiting ? { ...p, off: p.wantoff, waiting: undefined } : p));
    return { ...view, skills: settle(view.skills), servers: settle(view.servers), waiting: undefined };
}

const pause = () => new Promise((resolve) => setTimeout(resolve, AnswerMs));

export function contextPreviewModel(state: string, now: number): ContextModel {
    const at = now - 4 * 60_000;
    const view = state === "loading" ? null : (Views[state] ?? fullContext)(at);
    const model: ContextModel = ContextModel.make(
        ContextTerminal,
        {
            read: () => Promise.resolve(globalStore.get(model.viewAtom)),
            switchPart: (_, part, off) =>
                Promise.resolve(
                    change(model, (v) =>
                        withPart(v, part.name, { wantoff: off || undefined, waiting: !!part.off !== off || undefined })
                    )
                ),
            undo: () =>
                Promise.resolve(
                    change(model, (v) => {
                        const back = (parts: ContextPart[]) =>
                            parts.map((p) => (p.waiting ? { ...p, wantoff: p.off, waiting: undefined } : p));
                        return { ...v, skills: back(v.skills), servers: back(v.servers), waiting: undefined };
                    })
                ),
            restart: async () => {
                await pause();
                model.accept(change(model, applied));
                return { status: "restarted", message: "" };
            },
            input: async (req) => {
                if (req.action === "clear") {
                    await pause();
                }
                if (req.action === "compact") {
                    setTimeout(() => {
                        const less = (v: ContextView): ContextView => ({
                            ...v,
                            compactions: (v.compactions ?? 0) + 1,
                            percent: 25,
                        });
                        model.accept(change(model, less));
                    }, AnswerMs);
                }
                if (req.action === "context") {
                    setTimeout(() => {
                        const asked = Date.now();
                        model.accept(change(model, (v) => ({ ...v, room: contextRoom(asked) })));
                    }, AnswerMs);
                }
                return { result: "sent", message: "" };
            },
        },
        view
    );
    if (state in Notes) {
        globalStore.set(model.noteAtom, Notes[state]);
    }
    if (state === "restarting" || state === "compact" || state === "ask") {
        globalStore.set(model.viewAtom, state === "restarting" ? waitingContext(at) : view);
        globalStore.set(model.busyAtom, state === "restarting" ? "restart" : state);
    }
    if (state === "clearing") {
        globalStore.set(model.clearingAtom, true);
    }
    if (state in Questions) {
        globalStore.set(model.viewAtom, waitingContext(at));
        // The sentence is worded once, when wavesrv's answer comes: here, once the language is loaded.
        void I18nModel.getInstance()
            .whenReady()
            .then(() =>
                globalStore.set(model.questionAtom, {
                    text: serverText(Questions[state], ""),
                    what: "restart",
                    go: () => model.restart([]),
                })
            );
    }
    if (state === "error") {
        globalStore.set(model.viewAtom, null);
        globalStore.set(model.errorAtom, "no companion runs for this terminal");
    }
    return model;
}
