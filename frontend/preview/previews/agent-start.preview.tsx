// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Starting an agent past what this computer takes (#2770) on invented data: ?view=companion is the companion's empty
// state before and after the question, ?view=questions the three questions, ?view=dialog the choice dialog of Restart
// work and the Integration panel's agents (?asking=0 before the question), ?view=notice the one notice when the agents
// went over the budget. ?lang=fr shows them in French, ?theme=light the light theme.

import { globalStore } from "@/app/store/jotaiStore";
import { useMemo } from "react";
import { AgentStartConfirm } from "../../moltenterm-shell/agent-start/agent-start-confirm";
import { StartPrompt, StartQuestion } from "../../moltenterm-shell/agent-start/agent-start-model";
import { EmptyState } from "../../moltenterm-shell/empty-state";
import { I18nModel, useT } from "../../moltenterm-shell/i18n/i18n";
import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import { notificationMessage, notificationTitle } from "../../moltenterm-shell/notifications-model";
import { PendingChoice } from "../../moltenterm-shell/reviews/agent-choice";
import { AgentChoiceDialog } from "../../moltenterm-shell/reviews/agent-choice-dialog";
import "../../moltenterm-shell/suite/button.css";
import { ToastStack } from "../../moltenterm-shell/toast-stack";
import { Toasts } from "../../moltenterm-shell/toast-store";

const params = new URLSearchParams(globalThis.location?.search);
const language = params.get("lang");
if (language) {
    I18nModel.getInstance().setLanguageSetting(language);
}
if (params.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}
const view = params.get("view") ?? "companion";
const kind = (params.get("kind") ?? "limit") as StartQuestion["kind"];

const Limit: StartQuestion = { kind: "limit", working: 6, max: 6 };
const Over: StartQuestion = { kind: "over", working: 8, max: 6 };
const Busy: StartQuestion = { kind: "busy", working: 2, max: 6 };

function asking(question: StartQuestion): StartPrompt {
    const prompt = new StartPrompt(async () => null);
    globalStore.set(prompt.questionAtom, question);
    return prompt;
}

function Cell({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <section className="flex flex-col gap-2">
            <h2 className="text-11 font-semibold tracking-wider text-muted uppercase">{title}</h2>
            {children}
        </section>
    );
}

function Companion({ question }: { question: StartQuestion }) {
    const t = useT();
    const prompt = useMemo(() => (question == null ? new StartPrompt(async () => null) : asking(question)), [question]);
    return (
        <div
            className="h-[360px] w-[380px] overflow-hidden rounded-6 border border-border bg-surface-1"
            data-testid="companion-frame"
        >
            <EmptyState
                icon="terminal"
                title={t("companion.status.noAgent")}
                hint={t("companion.status.noAgentDetail")}
                primary={{ label: t("companion.startHere", { name: "Claude Code" }), onClick: () => {} }}
                secondary={{ label: t("companion.attachOther"), onClick: () => {} }}
            >
                <AgentStartConfirm prompt={prompt} className="mt-2 w-full text-left" />
            </EmptyState>
        </div>
    );
}

const Choice: Omit<PendingChoice, "answer"> = {
    kind: "restart",
    number: 2770,
    branch: "feature/2770-resources-ask-past-budget",
    base: "develop",
    round: 2,
    agent: "Claude Code",
    agentid: "claude",
    agents: [
        { id: "claude", name: "Claude Code", installed: true },
        { id: "codex", name: "Codex", installed: true },
    ],
};

function Notice() {
    const Now = Date.now();
    const entry = {
        title: "More agents work than this computer takes",
        titletext: { code: "notif.resources.overTitle" },
        message:
            "8 agents work and this computer takes 6. Nothing is stopped; let some of them finish before you start more.",
        messagetext: { code: "notif.resources.over", vars: { count: "8", max: "6" } },
    };
    const toasts = Toasts.getInstance();
    if (toasts.stack().length === 0) {
        // Worded when it shows, as the notification's toast is: the language may still be loading now.
        toasts.push({
            id: `notice:${Now}`,
            kind: "info",
            title: notificationTitle(entry),
            message: notificationMessage(entry),
            text: () => ({ title: notificationTitle(entry), message: notificationMessage(entry) }),
            stays: true,
        });
    }
    return (
        <div className="h-[260px] w-[420px]">
            <ToastStack onOpenCenter={() => {}} />
        </div>
    );
}

export function AgentStartPreview() {
    if (view === "dialog") {
        const pending: PendingChoice = { ...Choice, answer: () => {} };
        const prompt = params.get("asking") === "0" ? new StartPrompt(async () => null) : asking(Limit);
        return (
            <div className="h-[560px] w-[620px] bg-surface-0" data-testid="agent-start-preview">
                <AgentChoiceDialog pending={pending} prompt={prompt} />
            </div>
        );
    }
    if (view === "notice") {
        return (
            <div className="bg-surface-0 p-6 text-primary" data-testid="agent-start-preview">
                <Notice />
            </div>
        );
    }
    if (view === "questions") {
        return (
            <div
                className="flex w-[420px] flex-col gap-5 bg-surface-0 px-6 pt-16 pb-6 text-primary"
                data-testid="agent-start-preview"
            >
                <Cell title="The agents fill the places">
                    <AgentStartConfirm prompt={asking(Limit)} />
                </Cell>
                <Cell title="More agents than the computer takes">
                    <AgentStartConfirm prompt={asking(Over)} />
                </Cell>
                <Cell title="The computer is loaded">
                    <AgentStartConfirm prompt={asking(Busy)} />
                </Cell>
            </div>
        );
    }
    const question = params.get("asking") === "0" ? null : kind === "over" ? Over : kind === "busy" ? Busy : Limit;
    return (
        <div
            className="flex w-[420px] flex-col gap-4 bg-surface-0 px-6 pt-16 pb-6 text-primary"
            data-testid="agent-start-preview"
        >
            <Companion question={question} />
        </div>
    );
}
