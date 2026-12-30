// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Reconnect and share (#2724): which action an agent's situation allows, what its row says in each state, and how the
// answers of the restart and typed-input routes read. The run itself is browser-reconnect-store.test.ts.

import { describe, expect, it, vi } from "vitest";
import { matrixWith, RealMatrix } from "../agent-info/agent-features-fixture";
import { I18nModel } from "../i18n/i18n";
import {
    inputActionResult,
    McpReconnectMinVersion,
    reconnectFailureText,
    reconnectInFlight,
    reconnectPlan,
    reconnectRow,
    reconnectWaitingBlock,
    restartActionResult,
    RestartCuredReasons,
    versionAtLeast,
    type ReconnectFacts,
    type ReconnectRequestView,
    type ReconnectRowFacts,
} from "./browser-reconnect";

const plan = (facts: ReconnectFacts) => reconnectPlan({ agentId: "claude", matrix: RealMatrix, ...facts });
const stopped = { key: "molten-browser:42", state: "stopped" as const, controllable: true };
const versioned = (clientversion: string) => ({ key: "molten-browser:42", state: "broken" as const, clientversion });

describe("the version Claude Code reconnects a server from", () => {
    it("compares dotted numbers, and a version that is none is not enough", () => {
        expect(McpReconnectMinVersion).toBe("2.1.284");
        expect(versionAtLeast("2.1.333", "2.1.284")).toBe(true);
        expect(versionAtLeast("2.1.284", "2.1.284")).toBe(true);
        expect(versionAtLeast("2.1.283", "2.1.284")).toBe(false);
        expect(versionAtLeast("2.2", "2.1.284")).toBe(true);
        expect(versionAtLeast("10.0.0", "2.1.284")).toBe(true);
        expect(versionAtLeast("v2.1.300", "2.1.284")).toBe(true);
        expect(versionAtLeast("2.1.284-beta", "2.1.284")).toBe(true);
        expect(versionAtLeast("", "2.1.284")).toBe(false);
        expect(versionAtLeast(undefined, "2.1.284")).toBe(false);
        expect(versionAtLeast("unknown", "2.1.284")).toBe(false);
    });
});

describe("the action of an agent without MoltenTerm's browser (#2724)", () => {
    it("restarts an agent that started without the browser, Claude Code and Codex alike", () => {
        expect(plan({ link: "without" })).toBe("restart");
        expect(plan({ agentId: "codex", link: "without" })).toBe("restart");
    });

    it("offers nothing to an agent the launcher never gives the browser", () => {
        expect(plan({ agentId: "kimi", link: "without" })).toBe("none");
        expect(plan({ agentId: "gemini", link: "lost" })).toBe("none");
        expect(plan({ agentId: undefined, link: "without" })).toBe("none");
        expect(plan({ agentId: "nobody", link: "without" })).toBe("none");
    });

    it("offers no restart to an agent whose matrix has no resume", () => {
        const claude = RealMatrix.agents.find((a) => a.id === "claude");
        const matrix = matrixWith({
            ...claude,
            id: "noresume",
            features: { ...claude.features, resume: { level: "none", reason: "noadapter" } },
        });
        expect(reconnectPlan({ agentId: "noresume", link: "without", matrix })).toBe("none");
        expect(reconnectPlan({ agentId: "noresume", link: "lost", matrix })).toBe("none");
        expect(reconnectPlan({ agentId: "claude", link: "without", matrix })).toBe("restart");
    });

    it("reconnects a Claude Code session that lost its server, without restarting it, from 2.1.284", () => {
        expect(plan({ link: "lost", linkInfo: versioned("2.1.333") })).toBe("mcpreconnect");
        expect(plan({ link: "lost", linkInfo: versioned("2.1.284") })).toBe("mcpreconnect");
    });

    it("restarts a Claude Code session of an older or unknown version, and every Codex session that lost it", () => {
        expect(plan({ link: "lost", linkInfo: versioned("2.1.200") })).toBe("restart");
        expect(plan({ link: "lost", linkInfo: versioned("") })).toBe("restart");
        expect(plan({ link: "lost" })).toBe("restart");
        expect(plan({ agentId: "codex", link: "lost", linkInfo: versioned("9.9.9") })).toBe("restart");
        expect(plan({ agentId: "codex", link: "lost" })).toBe("restart");
    });

    it("takes MoltenTerm's own reconnect, which types nothing, for a link the registry still reaches", () => {
        expect(plan({ link: "lost", linkInfo: stopped })).toBe("linkreconnect");
        expect(plan({ agentId: "codex", link: "lost", linkInfo: stopped })).toBe("linkreconnect");
        expect(plan({ link: "unknown", linkInfo: stopped })).toBe("linkreconnect");
        expect(plan({ link: "lost", linkInfo: { ...stopped, controllable: false, clientversion: "2.1.333" } })).toBe(
            "mcpreconnect"
        );
    });

    it("restarts an agent whose launch arguments left the browser out, and only for those reasons", () => {
        for (const reasonCode of RestartCuredReasons) {
            expect(plan({ link: "skipped", reasonCode })).toBe("restart");
            expect(plan({ agentId: "codex", link: "skipped", reasonCode })).toBe("restart");
        }
        for (const reasonCode of [
            "integration.reason.managedmcp",
            "integration.reason.managedprovided",
            "integration.reason.alreadyyours",
            "integration.reason.browsernotinstalled",
            "integration.reason.browserconfignotwritten",
            "integration.reason.fileunreadable",
            "",
            undefined,
        ]) {
            expect(plan({ link: "skipped", reasonCode })).toBe("none");
        }
    });

    it("keeps today's row where a restart would not help: the hookup is off, a link is back by itself, MoltenTerm did not answer", () => {
        for (const link of ["offall", "offagent", "reconnecting", "unanswered", "updated", "unknown"] as const) {
            expect(plan({ link })).toBe("none");
        }
        expect(plan({})).toBe("none");
    });
});

describe("the answers of a restart and of a typed line", () => {
    it("reads a restart: done, busy, or a refusal in words", () => {
        expect(restartActionResult({ status: "restarted", message: "" })).toEqual({ kind: "done", guessed: false });
        expect(restartActionResult({ status: "restarted", message: "", guessed: true })).toEqual({
            kind: "done",
            guessed: true,
        });
        expect(restartActionResult({ status: "agentbusy", message: "working" })).toEqual({
            kind: "busy",
            busy: "working",
        });
        expect(restartActionResult({ status: "agentstuck", message: "It did not exit." })).toEqual({
            kind: "failed",
            reason: "It did not exit.",
        });
        expect(
            restartActionResult({
                status: "needconfirm",
                message: "It loses --tools.",
                losses: ["run:1:2", "option:--tools"],
            })
        ).toEqual({ kind: "asks", question: "It loses --tools.", losses: ["run:1:2", "option:--tools"] });
        expect(restartActionResult(null).kind).toBe("failed");
    });

    it("reads a typed line: sent, the agent busy, a draft, or a refusal in words", () => {
        expect(inputActionResult({ result: "sent", message: "" })).toEqual({ kind: "done" });
        expect(inputActionResult({ result: "refused", reason: "working", message: "" })).toEqual({
            kind: "busy",
            busy: "working",
        });
        expect(inputActionResult({ result: "refused", reason: "waiting", message: "" })).toEqual({
            kind: "busy",
            busy: "waiting",
        });
        expect(inputActionResult({ result: "refused", reason: "draft", message: "" })).toEqual({ kind: "draft" });
        expect(
            inputActionResult({ result: "refused", reason: "notforeground", message: "vim is in the foreground." })
        ).toEqual({ kind: "failed", reason: "vim is in the foreground." });
        expect(inputActionResult(null).kind).toBe("failed");
    });
});

describe("the agent's row, in each state of its request", () => {
    const facts: ReconnectRowFacts = {
        label: "Albane · Claude Code — Atelier",
        name: "Albane",
        link: "without",
        plan: "restart",
    };
    const calls: string[] = [];
    const handlers = {
        start: () => calls.push("start"),
        cancel: () => calls.push("cancel"),
        accept: (losses) => calls.push(`accept ${losses.join(" ")}`),
    };
    const view = (over: Partial<ReconnectRequestView>): ReconnectRequestView => ({
        blockId: "term-a",
        plan: "restart",
        state: "queued",
        targets: ["web/t1"],
        ...over,
    });
    const row = (over: Partial<ReconnectRequestView> | null, f: Partial<ReconnectRowFacts> = {}) =>
        reconnectRow({ ...facts, ...f }, over == null ? undefined : view(over), handlers);

    it("offers the action before anything is asked, with what it does on hover, and the menu stays open", () => {
        const item = row(null);
        expect(item).toMatchObject({
            label: "Albane · Claude Code — Atelier",
            sublabel: "Started without MoltenTerm's browser",
            tone: "muted",
            stays: true,
            action: { label: "Restart and share", kind: "primary", icon: "rotate" },
        });
        expect(item.tooltip).toContain("Albane exits with its own exit command and resumes the same conversation");
        item.click();
        expect(calls.splice(0)).toEqual(["start"]);
    });

    it("says each way an agent came to have no browser, and the action that fits it", () => {
        expect(row(null, { link: "lost", plan: "mcpreconnect" })).toMatchObject({
            sublabel: "Lost its connection to the browser",
            action: { label: "Reconnect and share", kind: "primary", icon: "plug" },
        });
        expect(row(null, { link: "lost", plan: "linkreconnect" }).tooltip).toContain(
            "reconnects Albane's molten-browser tool without restarting its session"
        );
        expect(row(null, { link: "skipped", linkReason: "you passed --strict-mcp-config" }).sublabel).toBe(
            "Started without the browser: you passed --strict-mcp-config"
        );
        expect(row(null, { link: "skipped" }).sublabel).toBe("Started without MoltenTerm's browser");
    });

    it("queues behind a working agent and behind one that waits for an answer, and Cancel does nothing else", () => {
        const working = row({ state: "queued", busy: "working" });
        expect(working).toMatchObject({
            dot: "running",
            sublabel: "Working: restarts at the end of its turn",
            action: { label: "Cancel", kind: "secondary" },
            stays: true,
        });
        working.click();
        expect(calls.splice(0)).toEqual(["cancel"]);
        expect(row({ state: "queued", busy: "waiting" })).toMatchObject({
            dot: "waiting",
            sublabel: "Waiting for your answer: restarts once you have answered",
        });
        expect(row({ state: "queued", busy: "working", plan: "mcpreconnect" }).sublabel).toBe(
            "Working: reconnects at the end of its turn"
        );
        expect(row({ state: "queued", busy: "waiting", plan: "mcpreconnect" }).sublabel).toBe(
            "Waiting for your answer: reconnects once you have answered"
        );
    });

    it("shows the wait in the row's own words, with a busy mark, and a click does nothing more", () => {
        for (const [state, text] of [
            ["restarting", "Restarting its session…"],
            ["waitingsession", "Waiting for its browser…"],
            ["reconnecting", "Reconnecting…"],
        ] as const) {
            const item = row({ state });
            expect(item).toMatchObject({ sublabel: text, action: { label: text, kind: "busy" }, stays: true });
            item.click();
        }
        expect(calls).toEqual([]);
    });

    it("says the tab is shared, and which conversation came back when it had to be guessed", () => {
        expect(row({ state: "shared", sessionId: "s1" })).toMatchObject({
            sublabel: "Tab shared",
            action: { label: "Shared", kind: "done" },
        });
        expect(row({ state: "shared", sessionId: "s1", guessed: true }).sublabel).toBe(
            "Tab shared: it resumed the most recent conversation of this folder"
        );
    });

    it("says why it failed in plain words, in the danger tone, and offers to try again", () => {
        const timeout = row({ state: "failed", failure: { kind: "timeout", seconds: 60 } });
        expect(timeout).toMatchObject({
            tone: "danger",
            sublabel: "Albane did not come back with the browser within 60 s",
            action: { label: "Try again", kind: "primary", icon: "rotate" },
        });
        timeout.click();
        expect(calls.splice(0)).toEqual(["start"]);
        expect(row({ state: "failed", failure: { kind: "draft" } }).sublabel).toBe(
            "A message not sent yet is in its prompt: send it or clear it"
        );
        expect(row({ state: "failed", failure: { kind: "failed", reason: "It did not exit in time." } }).sublabel).toBe(
            "Not reconnected: It did not exit in time."
        );
        expect(reconnectFailureText({ kind: "timeout", seconds: 30 }, "Gaspard")).toBe(
            "Gaspard did not come back with the browser within 30 s"
        );
    });

    it("asks what the restart would lose in its own words, and goes on only from its own button", () => {
        const question =
            "--strict-mcp-config can limit what Claude Code may do: once restarted, it may do more than now.";
        const item = row({ state: "asks", question, losses: ["run:1:2", "option:--strict-mcp-config"] });
        expect(item).toMatchObject({
            sublabel: question,
            action: { label: "Restart anyway", kind: "primary" },
            stays: true,
        });
        item.click();
        expect(calls.splice(0)).toEqual(["accept run:1:2 option:--strict-mcp-config"]);
        expect(reconnectInFlight("asks")).toBe(false);
    });

    it("counts a request as running until it is shared or failed", () => {
        expect(
            ["queued", "reconnecting", "restarting", "waitingsession"].map((s) => reconnectInFlight(s as any))
        ).toEqual([true, true, true, true]);
        expect(reconnectInFlight("shared")).toBe(false);
        expect(reconnectInFlight("failed")).toBe(false);
    });

    it("finds the agent whose request will share a tab, so the toolbar shows the wait", () => {
        const views = {
            "term-a": view({ blockId: "term-a", state: "waitingsession", targets: ["web/t1"] }),
            "term-b": view({ blockId: "term-b", state: "shared", targets: ["web/t2"] }),
            "term-c": view({ blockId: "term-c", state: "queued", targets: ["web/t3", "web/t4"] }),
        };
        expect(reconnectWaitingBlock(views, "web/t1")).toBe("term-a");
        expect(reconnectWaitingBlock(views, "web/t2")).toBeNull();
        expect(reconnectWaitingBlock(views, "web/t4")).toBe("term-c");
        expect(reconnectWaitingBlock(views, "web/other")).toBeNull();
        expect(reconnectWaitingBlock(undefined, "web/t1")).toBeNull();
    });
});

describe("the row in French (the validated mockup's words)", () => {
    it("words each state as the mockup does, and never agrees a participle with the agent's name", () => {
        const language = I18nModel.getInstance();
        language.setLanguageSetting("fr");
        try {
            const facts: ReconnectRowFacts = {
                label: "Albane · Claude Code — Atelier",
                name: "Albane",
                link: "without",
                plan: "restart",
            };
            const handlers = { start: vi.fn(), cancel: vi.fn(), accept: vi.fn() };
            const at = (state: ReconnectRequestView["state"], over: Partial<ReconnectRequestView> = {}) =>
                reconnectRow(facts, { blockId: "b", plan: "restart", state, targets: [], ...over }, handlers);
            const idle = reconnectRow(facts, undefined, handlers);
            expect(idle.sublabel).toBe("Démarrée sans le navigateur de MoltenTerm");
            expect(idle.action.label).toBe("Relancer et partager");
            expect(idle.tooltip).toBe(
                "Albane quitte sa session par sa propre commande et reprend la même conversation dans le même panneau, avec le navigateur de MoltenTerm. L'onglet lui est ensuite partagé."
            );
            expect(reconnectRow({ ...facts, link: "lost", plan: "mcpreconnect" }, undefined, handlers)).toMatchObject({
                sublabel: "A perdu sa connexion au navigateur",
                action: { label: "Reconnecter et partager" },
            });
            // A colon is always preceded by a no-break space in French.
            expect(at("queued", { busy: "working" }).sublabel).toBe("Travaille : relance à la fin de son tour");
            expect(at("queued", { busy: "waiting" }).sublabel).toBe(
                "Attend votre réponse : relance une fois que vous aurez répondu"
            );
            expect(at("queued", { busy: "working" }).action.label).toBe("Annuler");
            expect(at("restarting").sublabel).toBe("Relance de sa session…");
            expect(at("waitingsession").sublabel).toBe("En attente de son navigateur…");
            expect(at("reconnecting").sublabel).toBe("Reconnexion…");
            expect(at("shared")).toMatchObject({ sublabel: "Onglet partagé", action: { label: "Partagé" } });
            const failed = at("failed", { failure: { kind: "timeout", seconds: 60 } });
            expect(failed.sublabel).toBe("Albane n'a pas retrouvé le navigateur dans les 60 s");
            expect(failed.action.label).toBe("Réessayer");
            expect(at("failed", { failure: { kind: "draft" } }).sublabel).toBe(
                "Un message non envoyé attend dans son invite : envoyez-le ou effacez-le"
            );
        } finally {
            language.setLanguageSetting("en");
        }
    });
});
