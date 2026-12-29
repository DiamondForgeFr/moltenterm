// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The window's two calls to wavesrv for giving files to an agent. Only the app's window may make them (the route's
// policy), and wavesrv decides again at the moment of sending: nothing the dialog showed is trusted.

import { TabRpcClient } from "@/app/store/wshrpcutil";
import {
    GiveCheckCommand,
    GiveCommand,
    GiveRoute,
    type GiveCheck,
    type GiveCheckRequest,
    type GiveRequest,
    type GiveResponse,
} from "./give-model";

const CheckTimeoutMs = 15000;
// Typing waits for the agent's terminal; wavesrv gives up after 30 s.
const GiveTimeoutMs = 35000;

export type GiveClient = {
    check: (req: GiveCheckRequest) => Promise<GiveCheck>;
    give: (req: GiveRequest) => Promise<GiveResponse>;
};

export const RpcGiveClient: GiveClient = {
    check: (req) => TabRpcClient.wshRpcCall(GiveCheckCommand, req, { route: GiveRoute, timeout: CheckTimeoutMs }),
    give: (req) => TabRpcClient.wshRpcCall(GiveCommand, req, { route: GiveRoute, timeout: GiveTimeoutMs }),
};
