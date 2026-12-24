// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The message fields of the window's terminals (FR-CONV-003, #3070): one model per terminal, kept while the terminal lives,
// and what each reads of the window (the agent's state, wavesrv, the clock, the terminal's look). The preview server and the
// tests give their own (setComposerDeps).

import { atom } from "jotai";
import { agentCallName, agentPromptState, AgentStateInfo } from "../../agent-state-model";
import { AgentStates } from "../../agent-state-store";
import { askOfBlock } from "../../companion/companion-permit-model";
import { PermitModel, startPermitWatch } from "../../companion/companion-permit-store";
import { onForgetKept } from "../conversation-kept";
import { runKey } from "../look-model";
import { ComposerDeps, ComposerFacts, ComposerModel, NoFacts, sameFacts } from "./composer-model";
import { interruptAgent, sendConversationMessage } from "./composer-wire";

export function factsOf(info: AgentStateInfo): ComposerFacts {
    if (info == null || !info.agent) {
        return NoFacts;
    }
    return {
        agent: info.agent,
        name: agentCallName(info),
        working: agentPromptState(info) === "working",
        waiting: info.state === "waiting",
        run: runKey({ agent: info.agent, started: info.started, hooked: info.hooked }),
        started: info.started ?? 0,
        lineLoads: info.state === "working",
    };
}

export function windowComposerDeps(blockId: string): ComposerDeps {
    const info = AgentStates.getInstance().blockAtom(blockId);
    // The same facts while they are the same: the agent's state changes with every step it takes, and the field reads only
    // these.
    let last = NoFacts;
    const facts = atom((get) => {
        const next = factsOf(get(info));
        if (!sameFacts(last, next)) {
            last = next;
        }
        return last;
    });
    return {
        facts,
        send: (req) => sendConversationMessage(req),
        interrupt: (agent) => interruptAgent(blockId, agent),
        now: () => Date.now(),
        after: (ms, run) => {
            const handle = setTimeout(run, ms);
            return () => clearTimeout(handle);
        },
        // The switch's own choice, loaded when it is first needed: it holds the terminal's focus routines.
        gotoTerminal: () => void import("../look-switch").then((m) => m.chooseOnSwitch(blockId, "terminal", false)),
        // The gate's copy of this window, read from the windows-only route (companion-permit-store.ts).
        request: atom((get) => askOfBlock(get(PermitModel.getInstance().stateAtom), blockId)),
        answer: (request, decision, picks) => PermitModel.getInstance().answer(request, decision, picks),
        // A view of its own each time: wavesrv tells the views of one terminal apart, and one leaving never drops another's.
        watch: () => startPermitWatch(PermitModel.getInstance(), blockId, undefined, crypto.randomUUID()),
    };
}

const models = new Map<string, ComposerModel>();
let makeDeps: (blockId: string) => ComposerDeps = windowComposerDeps;

export function setComposerDeps(make: (blockId: string) => ComposerDeps) {
    makeDeps = make;
}

export function composerOf(blockId: string): ComposerModel {
    let rtn = models.get(blockId);
    if (rtn == null) {
        rtn = new ComposerModel(blockId, makeDeps(blockId));
        models.set(blockId, rtn);
    }
    return rtn;
}

export function forgetComposer(blockId: string) {
    models.get(blockId)?.dispose();
    models.delete(blockId);
}

export function resetComposers() {
    for (const blockId of [...models.keys()]) {
        forgetComposer(blockId);
    }
}

onForgetKept(forgetComposer);
