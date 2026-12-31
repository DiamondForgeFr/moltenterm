// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A reopened terminal starts the agent it held again on its session (FR-SHELL-088): its window types the command once, then
// forgets it. When that command does not repeat the options the agent was started with, or when they could not be read, the
// developer is asked first (#3177), with the sentences and the dialog of a restart that loses them (#3041).

import { globalStore } from "@/app/store/jotaiStore";
import * as WOS from "@/app/store/wos";
import { RpcApi } from "@/app/store/wshclientapi";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { fireAndForget } from "@/util/util";
import { atom, PrimitiveAtom, useAtomValue } from "jotai";
import { Check, Copy } from "lucide-react";
import { useEffect, useMemo } from "react";
import { DialogFrame } from "../dialog-frame";
import { useT } from "../i18n/i18n";
import { typeCommandWhenReady } from "../palette/palette-actions";
import { MoltenButton } from "../suite/button";
import { useCopiedFlash } from "../suite/use-copied-flash";
import { OptionNames } from "../termupdate/option-names";
import { readResumeAgent, ResumeAgent, ResumeAgentMetaKey, resumeLosses } from "./reopen-model";

export class ResumeAgents {
    private static instance: ResumeAgents = null;

    // Each terminal is settled once per window, even when its meta echoes back before the clear lands.
    settled = new Set<string>();
    // The terminals whose question waits, in their order: a view that comes back with several agents asks one at a time.
    waitingAtom = atom([]) as PrimitiveAtom<string[]>;

    private constructor() {}

    static getInstance(): ResumeAgents {
        if (ResumeAgents.instance == null) {
            ResumeAgents.instance = new ResumeAgents();
        }
        return ResumeAgents.instance;
    }

    // came: a terminal shows with the agent it held. Nothing is asked when the command loses nothing.
    came(blockId: string, agent: ResumeAgent): void {
        if (!blockId || agent == null || this.settled.has(blockId)) {
            return;
        }
        if (!resumeLosses(agent)) {
            fireAndForget(() => this.settle(blockId, agent.command));
            return;
        }
        const waiting = globalStore.get(this.waitingAtom);
        if (!waiting.includes(blockId)) {
            globalStore.set(this.waitingAtom, [...waiting, blockId]);
        }
    }

    left(blockId: string): void {
        const waiting = globalStore.get(this.waitingAtom);
        if (waiting.includes(blockId)) {
            globalStore.set(
                this.waitingAtom,
                waiting.filter((id) => id !== blockId)
            );
        }
    }

    // command: "" leaves the terminal at its prompt. The meta goes first, so the command is never typed twice.
    async settle(blockId: string, command: string): Promise<void> {
        if (this.settled.has(blockId)) {
            return;
        }
        this.settled.add(blockId);
        this.left(blockId);
        await RpcApi.SetMetaCommand(TabRpcClient, {
            oref: WOS.makeORef("block", blockId),
            meta: { [ResumeAgentMetaKey]: null } as MetaType,
        });
        if (command) {
            await typeCommandWhenReady(blockId, command);
        }
    }
}

export function ResumeAgentHost({ blockId, value }: { blockId: string; value: unknown }) {
    const model = ResumeAgents.getInstance();
    // The block's meta is a new object at each of its updates: the question must not lose its turn, nor its focus, then.
    const key = JSON.stringify(value ?? null);
    const agent = useMemo(() => readResumeAgent(JSON.parse(key)), [key]);
    const waiting = useAtomValue(model.waitingAtom);
    useEffect(() => {
        model.came(blockId, agent);
        return () => model.left(blockId);
    }, [blockId, agent]);
    if (agent == null || waiting[0] !== blockId) {
        return null;
    }
    return (
        <ResumeAgentDialog
            agent={agent}
            onResume={() => fireAndForget(() => model.settle(blockId, agent.command))}
            onCancel={() => fireAndForget(() => model.settle(blockId, ""))}
        />
    );
}

// Cancel is the way to keep the options, by typing the command again with them: it must be easy to take along.
export function CopyCommand({ command }: { command: string }) {
    const t = useT();
    const [copied, flashCopied] = useCopiedFlash();
    const label = copied ? t("conversation.copy.done") : t("conversation.copy.command");
    const copy = () =>
        fireAndForget(async () => {
            await navigator.clipboard.writeText(command);
            flashCopied();
        });
    return (
        <MoltenButton
            type="button"
            variant="icon"
            size="sm"
            className="absolute top-0.5 right-1"
            onClick={copy}
            aria-label={label}
            data-tip={label}
            data-testid="molten-resume-copy"
        >
            {copied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
        </MoltenButton>
    );
}

export function ResumeAgentDialog({
    agent,
    onResume,
    onCancel,
}: {
    agent: ResumeAgent;
    onResume: () => void;
    onCancel: () => void;
}) {
    const t = useT();
    const name = agent.name || agent.agent || t("termupdate.theAgent");
    return (
        <DialogFrame
            role="molten-resume-dialog"
            onEscape={onCancel}
            title={t("reopen.resume.title", { agent: name })}
            trapFocus
            buttons={
                <>
                    <MoltenButton type="button" onClick={onCancel} autoFocus>
                        {t("common.cancel")}
                    </MoltenButton>
                    <MoltenButton type="button" variant="primary" onClick={onResume}>
                        {t("reopen.resume.start", { agent: name })}
                    </MoltenButton>
                </>
            }
        >
            <p className="text-warning" data-role="molten-resume-losses">
                <OptionNames text={resumeLosses(agent)} />
            </p>
            <p className="text-secondary">{t("reopen.resume.body")}</p>
            <div className="relative rounded-4 border border-border bg-sink/30 py-1.5 pr-10 pl-2 font-mono text-11 text-secondary">
                <pre className="m-0 whitespace-pre-wrap break-all select-text">{agent.command}</pre>
                <CopyCommand command={agent.command} />
            </div>
            <p className="text-muted">{t("reopen.resume.note", { agent: name })}</p>
        </DialogFrame>
    );
}
