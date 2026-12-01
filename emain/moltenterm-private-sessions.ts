// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The sessions of private pages (#2727). A private panel's pages live in an Electron partition of their own whose name
// has no `persist:` prefix, so Electron keeps the session in memory: no storage path, nothing under the user data
// folder. This module is the only place that makes those names and the only one that knows which block holds which: the
// window asks for its panel's session (`moltenterm-private-session`) and gets a name back, and the webview attach hook
// (emain/authkey.ts) refuses any private name this module did not make, so a page, a terminal or a tampered block meta
// cannot reach a session it was not given. The names never reach the block meta: a restart finds no session and makes an
// empty one.
//
// Panels opened from a private page join its session (a family): a link to the signed-in site lands signed in. The
// session is cleared when the last panel of its family closes (wavesrv's blockclose), and when MoltenTerm quits.
//
// Nothing here logs an address, a cookie, a name or a value: each log line is a fixed sentence.

import { waveEventSubscribeSingle } from "@/app/store/wps";
import { randomUUID } from "crypto";
import * as electron from "electron";
import { ClientCertificateStore } from "../frontend/moltenterm-shell/browser/client-certificate";
import {
    ModePrivate,
    partitionNameVerdict,
    PrivateMode,
    PrivatePartitionPrefix,
    PrivateSessionAnswer,
    validBlockId,
    validSessionRequest,
} from "../frontend/moltenterm-shell/browser/private-page";
import { SitePermissionStore } from "../frontend/moltenterm-shell/browser/site-permission";
import { handleAppIpc } from "./moltenterm-privileged-ipc";

// renderer -> main (invoke): (blockId, { mode, join? }) -> { partition, mode, fresh }
export const PrivateSessionChannel = "moltenterm-private-session";

export const ClearLogLine = "private pages: a session was cleared";

export type PrivateFamily = {
    id: string;
    partition: string;
    mode: PrivateMode;
    session: electron.Session;
    blocks: Set<string>;
    // What this session's pages were asked and answered, in memory for the life of the session (never in a setting).
    permissions: SitePermissionStore;
    certificates: ClientCertificateStore;
    lookalikeAllowed: Set<string>;
};

const families = new Map<string, PrivateFamily>();
const familyByBlock = new Map<string, string>();
const familyByPartition = new Map<string, string>();
const familyBySession = new WeakMap<electron.Session, PrivateFamily>();
const clearedListeners = new Set<(family: PrivateFamily) => void>();
let installed = false;

// A name Electron keeps in memory (no `persist:`), unique to one session.
export function privatePartitionName(): string {
    return `${PrivatePartitionPrefix}${randomUUID()}`;
}

function makeFamily(mode: PrivateMode): PrivateFamily {
    const partition = privatePartitionName();
    const family: PrivateFamily = {
        id: randomUUID(),
        partition,
        mode,
        session: electron.session.fromPartition(partition),
        blocks: new Set(),
        permissions: {},
        certificates: {},
        lookalikeAllowed: new Set(),
    };
    families.set(family.id, family);
    familyByPartition.set(partition, family.id);
    familyBySession.set(family.session, family);
    return family;
}

function addBlock(family: PrivateFamily, blockId: string): void {
    family.blocks.add(blockId);
    familyByBlock.set(blockId, family.id);
}

export function familyOfBlock(blockId: string): PrivateFamily {
    const id = familyByBlock.get(blockId);
    return id == null ? null : (families.get(id) ?? null);
}

export function familyOfSession(session: electron.Session): PrivateFamily {
    return session == null ? null : (familyBySession.get(session) ?? null);
}

// The family of a page: a panel's webview or a popup it opened, which share the session.
export function familyOfContents(wc: electron.WebContents): PrivateFamily {
    if (wc == null || wc.isDestroyed()) {
        return null;
    }
    return familyOfSession(wc.session);
}

export function isPrivateSession(session: electron.Session): boolean {
    return familyOfSession(session) != null;
}

export function isPrivateContents(wc: electron.WebContents): boolean {
    return familyOfContents(wc) != null;
}

// The webview attach hook's question (emain/authkey.ts): a private name only when this module made it, and never one
// that asks to be kept on disk.
export function allowsWebviewPartition(partition: string): boolean {
    return partitionNameVerdict(partition, (name) => familyByPartition.has(name));
}

export function onPrivateFamilyCleared(listener: (family: PrivateFamily) => void): () => void {
    clearedListeners.add(listener);
    return () => clearedListeners.delete(listener);
}

// The session of a panel: the one it has, the one of the panel it opens from, or a new empty one. A panel that has none
// and asks for the discreet mode (after a restart: the copy it had was never on disk) gets a private session, whatever
// mode its block saved.
export function sessionForBlock(blockId: string, join?: string): PrivateSessionAnswer {
    const known = familyOfBlock(blockId);
    if (known != null) {
        return { partition: known.partition, mode: known.mode, fresh: false };
    }
    const joined = join != null && join !== blockId ? familyOfBlock(join) : null;
    if (joined != null) {
        addBlock(joined, blockId);
        return { partition: joined.partition, mode: joined.mode, fresh: false };
    }
    const family = makeFamily(ModePrivate);
    addBlock(family, blockId);
    return { partition: family.partition, mode: family.mode, fresh: true };
}

// The session's storage, cache, sign-ins and connections go, and nothing keeps pointing at it.
export async function clearFamily(family: PrivateFamily): Promise<void> {
    if (families.get(family.id) !== family) {
        return;
    }
    families.delete(family.id);
    familyByPartition.delete(family.partition);
    for (const blockId of family.blocks) {
        if (familyByBlock.get(blockId) === family.id) {
            familyByBlock.delete(blockId);
        }
    }
    family.blocks.clear();
    family.permissions = {};
    family.certificates = {};
    family.lookalikeAllowed.clear();
    for (const listener of clearedListeners) {
        try {
            listener(family);
        } catch {
            console.log("private pages: a listener of the clearing failed");
        }
    }
    const session = family.session;
    try {
        session.closeAllConnections();
    } catch {
        console.log("private pages: closing the connections failed");
    }
    const steps: Promise<unknown>[] = [];
    for (const step of [
        () => session.clearStorageData(),
        () => session.clearCache(),
        () => session.clearAuthCache(),
        () => session.clearHostResolverCache(),
    ]) {
        try {
            steps.push(Promise.resolve(step()));
        } catch {
            console.log("private pages: a step of the clearing failed");
        }
    }
    const results = await Promise.allSettled(steps);
    if (results.some((r) => r.status === "rejected")) {
        console.log("private pages: a step of the clearing failed");
    }
    console.log(ClearLogLine);
}

// A panel closed: the session goes with the last panel of its family, and stays while another one holds it.
export function releaseBlock(blockId: string): Promise<void> {
    const family = familyOfBlock(blockId);
    if (family == null) {
        return Promise.resolve();
    }
    family.blocks.delete(blockId);
    familyByBlock.delete(blockId);
    if (family.blocks.size > 0) {
        return Promise.resolve();
    }
    return clearFamily(family);
}

// Every session, at quit. The memory goes with the process anyway: this only closes what would otherwise be cut.
export function clearAllFamilies(): Promise<void> {
    return Promise.all(Array.from(families.values()).map((family) => clearFamily(family))).then(() => undefined);
}

export function privateFamilyCount(): number {
    return families.size;
}

function onBlockClose(event: { data?: unknown }): void {
    const blockId = event?.data;
    if (validBlockId(blockId)) {
        void releaseBlock(blockId);
    }
}

// Before any window: the window's channel and the quit.
export function installMoltentermPrivateSessions(): void {
    if (installed) {
        return;
    }
    installed = true;
    handleAppIpc(PrivateSessionChannel, (_event, blockId: unknown, request: unknown): PrivateSessionAnswer => {
        const valid = validSessionRequest(request);
        if (!validBlockId(blockId) || valid == null) {
            return null;
        }
        return sessionForBlock(blockId, valid.join);
    });
    electron.app.on("before-quit", () => {
        void clearAllFamilies();
    });
}

// Once wavesrv answers: a panel that closes ends its part of the session.
export function initMoltentermPrivateSessions(): void {
    waveEventSubscribeSingle({
        eventType: "blockclose",
        handler: (event) => onBlockClose(event as { data?: unknown }),
    });
}
