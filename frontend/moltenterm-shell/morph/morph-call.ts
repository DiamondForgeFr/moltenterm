// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Typing the morph call into the workspace's agent (#1653, #1672), for the Library's "Missing a tool?" card and the
// new view launcher's empty result. The rules are in morph-call-model.ts.

import { RpcApi } from "@/app/store/wshclientapi";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { stringToBase64 } from "@/util/util";
import { agentCallName, type AgentStateInfo } from "../agent-state-model";
import { AgentInputInfoCommand, AgentInputRoute, type AgentInputInfo } from "../command-panel/agent-commands";
import { t } from "../i18n/i18n";
import { MoltentermNotifications } from "../notifications-store";
import { showToast } from "../toast-store";
import { morphCallText } from "./morph-call-model";

const InfoTimeoutMs = 3000;

// Whether wavesrv says the agent takes typed text now. If not, or if it cannot be asked, a toast says why; request: what
// the developer wrote, shown in it when no surface holds it any more.
async function takesText(agent: AgentStateInfo, request?: string): Promise<boolean> {
    let key = "";
    try {
        const info: AgentInputInfo = await TabRpcClient.wshRpcCall(
            AgentInputInfoCommand,
            { blockid: agent.blockid },
            { route: AgentInputRoute, timeout: InfoTimeoutMs }
        );
        if (!info?.held) {
            return true;
        }
        key = info.held === "waiting" ? "server.termupdate.input.waiting" : "server.termupdate.line.working";
    } catch (e) {
        console.error("morph call: agent input info", agent.blockid, e);
        key = "server.termupdate.line.unsettled";
    }
    showToast({ kind: "warning", title: t(key, { agent: agentCallName(agent) }), message: request || undefined });
    return false;
}

// Goes to the agent's terminal, focuses it and types the call and the request, without Enter: the developer completes
// the request and sends it. Nothing is typed into an agent wavesrv knows to be busy, whose open question a letter could
// answer (#3104), nor when wavesrv does not say. leave closes the surface the request was written in, once the agent can
// take it. It is asked again right before typing, since the way to the terminal takes time.
export async function typeMorphCall(
    agent: AgentStateInfo,
    request?: string,
    leave?: () => Promise<void>
): Promise<void> {
    if (!(await takesText(agent))) {
        return;
    }
    await leave?.();
    await MoltentermNotifications.getInstance().goTo({
        workspaceid: agent.workspaceid,
        tabid: agent.tabid,
        blockid: agent.blockid,
    });
    if (!(await takesText(agent, request))) {
        return;
    }
    await RpcApi.ControllerInputCommand(TabRpcClient, {
        blockid: agent.blockid,
        inputdata64: stringToBase64(morphCallText(agent.agent, request)),
    });
}
