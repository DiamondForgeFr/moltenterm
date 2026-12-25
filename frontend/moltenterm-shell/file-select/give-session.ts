// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The one giving of a dialog (FR-FILE-006 AC-14): it asks wavesrv to type once. A request that arrives while one runs, or
// after a message was typed, is never sent: the instruction is submitted once, whatever is pressed twice. A failure of the
// call is a refusal, said in the interface language, and types nothing. The request names the agent the dialog showed
// (its provider, its run and its session): wavesrv refuses another one that took the pane meanwhile.

import { serverErrorText, serverText } from "../i18n/server-text";
import type { GiveClient } from "./give-client";
import { outcomeKind, type GiveAgentPin, type GiveOutcomeKind, type GiveResponse } from "./give-model";

export type GiveVerdict = { kind: GiveOutcomeKind; response: GiveResponse; text: string };

export class GiveSession {
    client: GiveClient;
    panelBlockId: string;
    paths: string[];
    conn: string;
    sending = false;
    typed = false;

    constructor(client: GiveClient, panelBlockId: string, paths: string[], conn: string) {
        this.client = client;
        this.panelBlockId = panelBlockId;
        this.paths = paths;
        this.conn = conn;
    }

    // null when nothing was asked: a giving is under way, or a message was typed already.
    async give(agentBlockId: string, pin: GiveAgentPin, instruction: string): Promise<GiveVerdict> {
        if (this.sending || this.typed) {
            return null;
        }
        this.sending = true;
        let response: GiveResponse;
        try {
            response = await this.client.give({
                panelblockid: this.panelBlockId,
                agentblockid: agentBlockId,
                instruction,
                paths: this.paths,
                conn: this.conn,
                agent: pin.agent,
                started: pin.started,
                sessionid: pin.sessionid,
            });
        } catch (e) {
            response = { result: "refused", message: serverErrorText(e) };
        } finally {
            this.sending = false;
        }
        response ??= { result: "refused", message: "" };
        const kind = outcomeKind(response);
        this.typed = kind !== "refused";
        return { kind, response, text: serverText(response.messagetext, response.message) };
    }
}
