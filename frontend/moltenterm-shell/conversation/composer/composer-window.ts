// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The message fields of the window's terminals (FR-CONV-003, #3070): one model per terminal, kept while the terminal lives,
// and what each reads of the window (the agent's state, wavesrv, the clock, the terminal's look). The preview server and the
// tests give their own (setComposerDeps).

import { ClientModel } from "@/app/store/client-model";
import { atoms, getAllBlockComponentModels, getFocusedBlockId } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import * as WOS from "@/app/store/wos";
import { base64ToArray } from "@/util/util";
import { atom } from "jotai";
import { agentCallName, agentPromptState, AgentStateInfo, agentToolName } from "../../agent-state-model";
import { AgentStates } from "../../agent-state-store";
import { MoltentermBrowserView } from "../../browser/browser-model";
import { askOfBlock } from "../../companion/companion-permit-model";
import { PermitModel, startPermitWatch } from "../../companion/companion-permit-store";
import { contextFolderOf, readContexts } from "../../contexts/context-model";
import { fileConfineScope } from "../../file-confine/file-confine";
import { HeaderProposals } from "../../header/header-proposals";
import { TermUpdates } from "../../termupdate/termupdate-store";
import { onForgetKept } from "../conversation-kept";
import { answersConversation, runKey, writesConversation } from "../look-model";
import { measureAgentLabel } from "./agent-mark";
import { windowMentionAgents } from "./composer-agents-window";
import { windowAtWorkDeps } from "./composer-at-work-window";
import type { AttachDeps, PageCapture } from "./composer-attach";
import { lastFocusedBrowser, watchBrowserFocus } from "./composer-browser-focus";
import { ComposerDeps, ComposerFacts, ComposerModel, NoFacts, sameFacts } from "./composer-model";
import {
    askConversationDraft,
    dropConversationImages,
    followConversationDraft,
    interruptAgent,
    listConversationCommands,
    listConversationFiles,
    readConversationImage,
    stageConversationImage,
    tellConversationList,
    tellConversationPrompt,
} from "./composer-wire";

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
        tool: agentToolName(info),
        readonly: !writesConversation(info.agent),
        answers: answersConversation(info.agent),
    };
}

// The bound the file panel keeps for this terminal's workspace (the project, else the workspace's folder, else its context's),
// "" for none or when the terminal is not on this computer: wavesrv lists the agent's folder only inside it.
function projectOf(blockId: string): string {
    const block = globalStore.get(WOS.getWaveObjectAtom<Block>(WOS.makeORef("block", blockId)));
    const workspace = globalStore.get(atoms.workspace);
    const clientMeta = globalStore.get(ClientModel.getInstance().clientAtom)?.meta;
    const folder = contextFolderOf(readContexts(clientMeta), workspace?.meta);
    return fileConfineScope(workspace, block?.meta?.connection, folder)?.root ?? "";
}

type CaptureView = {
    capturePage(): Promise<{ isEmpty(): boolean; toDataURL(): string }>;
    getTitle?: () => string;
    getURL?: () => string;
    getBoundingClientRect?: () => { width: number; height: number };
    isConnected?: boolean;
};
type BrowserModel = { viewType?: string; blockId?: string; activeWebview?: () => CaptureView };
type BrowserPage = { model: BrowserModel; view: CaptureView };

const MaxPageName = 80;

function browserModels(): BrowserModel[] {
    return getAllBlockComponentModels()
        .map((bcm) => bcm?.viewModel as unknown as BrowserModel)
        .filter((m) => m?.viewType === MoltentermBrowserView && typeof m.activeWebview === "function");
}

// A panel the window lays out and shows: a folded one, or one of another tab, has no size.
function shown(view: CaptureView): boolean {
    if (view.isConnected === false) {
        return false;
    }
    const rect = view.getBoundingClientRect?.();
    return rect == null || (rect.width > 0 && rect.height > 0);
}

// The page the writer means: the browser panel that has the focus, else the one they looked at last, else the first the window
// shows. A panel that is not shown is never taken: a folded or hidden page is not "the page" of anything.
export function pickBrowserPage(models: BrowserModel[], focused: string, last: string): BrowserPage {
    const pages = models
        .map((model) => ({ model, view: model.activeWebview?.() }))
        .filter((p) => p.view != null && shown(p.view));
    return (
        pages.find((p) => p.model.blockId === focused) ??
        pages.find((p) => p.model.blockId === last) ??
        pages[0] ??
        null
    );
}

// What names the page in a thumbnail: its title, else its host. Read from the panel for the writer's eyes only; it never
// goes to wavesrv and is never logged.
function pageName(view: CaptureView): string {
    // A page that is not ready has no title yet, and an address that is not one has no host: the name is what is left.
    let title = "";
    let host = "";
    try {
        title = (view.getTitle?.() ?? "").trim();
    } catch {
        title = "";
    }
    try {
        host = new URL(view.getURL?.() ?? "").host;
    } catch {
        host = "";
    }
    return (title || host).slice(0, MaxPageName);
}

// The page of the browser panel the writer was looking at (pickBrowserPage). Found by what the panel's model is, so that the field
// does not load the whole browser to ask. The picture is the page as the panel shows it, taken from the webview the writer chose
// to capture, and goes to nobody but wavesrv, as an image of this message.
export async function captureBrowserPage(): Promise<PageCapture> {
    const page = pickBrowserPage(browserModels(), getFocusedBlockId(), lastFocusedBrowser());
    const view = page?.view;
    if (view == null) {
        return { reason: "nopage" };
    }
    try {
        const image = await view.capturePage();
        if (image == null || image.isEmpty()) {
            return { reason: "failed" };
        }
        const url = image.toDataURL();
        const comma = url.indexOf(",");
        if (!url.startsWith("data:image/png;base64,") || comma < 0) {
            return { reason: "failed" };
        }
        return {
            blob: new Blob([new Uint8Array(base64ToArray(url.slice(comma + 1)))], { type: "image/png" }),
            name: pageName(view),
        };
    } catch (e) {
        console.error("conversation capture", e);
        return { reason: "failed" };
    }
}

function windowAttachDeps(blockId: string): AttachDeps {
    // From the first field on, so that the panel the writer looked at before choosing "Capture a page" is known.
    watchBrowserFocus((id) => browserModels().some((m) => m.blockId === id));
    return {
        stage: (data) => stageConversationImage(blockId, data),
        drop: (ids) => dropConversationImages(blockId, ids),
        readImage: (id) => readConversationImage(blockId, id),
        listFiles: (query) => listConversationFiles(blockId, query, projectOf(blockId)),
        listCommands: () => listConversationCommands(blockId),
        capturePage: () => captureBrowserPage(),
        agents: windowMentionAgents(blockId),
        measure: measureAgentLabel,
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
        interrupt: (agent) => interruptAgent(blockId, agent),
        tellPrompt: (mark, empty) => tellConversationPrompt(blockId, mark, empty),
        tellList: (mark, word) => tellConversationList(blockId, mark, word),
        now: () => Date.now(),
        after: (ms, run) => {
            const handle = setTimeout(run, ms);
            return () => clearTimeout(handle);
        },
        // The switch's own choice, loaded when it is first needed: it holds the terminal's focus routines.
        gotoTerminal: () => void import("../look-switch").then((m) => m.chooseOnSwitch(blockId, "terminal", false)),
        // Update terminal, by the terminal's header, which hosts its dialog.
        restart: {
            offered: atom((get) => get(TermUpdates.getInstance().blockAtom(blockId)) != null),
            ask: () => HeaderProposals.getInstance().request(blockId, "termupdate"),
        },
        // What fills the context: the Context block of this terminal's companion (#3041). Loaded with the click.
        showContext: () => void import("../../companion/companion-open").then((m) => m.showContext(blockId)),
        atWork: windowAtWorkDeps(blockId),
        // The gate's copy of this window, read from the windows-only route (companion-permit-store.ts).
        request: atom((get) => askOfBlock(get(PermitModel.getInstance().stateAtom), blockId)),
        answer: (request, decision, picks, word) => PermitModel.getInstance().answer(request, decision, picks, word),
        confirm: (request) => PermitModel.getInstance().confirm(request),
        // A view of its own each time: wavesrv tells the views of one terminal apart, and one leaving never drops another's.
        watch: () => startPermitWatch(PermitModel.getInstance(), blockId, undefined, crypto.randomUUID()),
        attach: windowAttachDeps(blockId),
        draft: {
            ask: (edit, shows, retry, out) => askConversationDraft(blockId, edit, shows, retry, out),
            follow: (heard) => followConversationDraft(blockId, heard),
        },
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
