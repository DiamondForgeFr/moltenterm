// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The way the startup JavaScript reaches the account surfaces (FR-ACCT-015, #2906, FR-PERF-007). The tag, the card's account
// parts, the pane's account in its header and the menus' tag show only while an agent has two accounts, which is not the
// case of most windows, so they are one chunk, agent-accounts-surfaces.tsx, that the first surface to need it loads. Every
// component here draws what the surface drew before the chunk came (nothing, the name, the sentence) and is replaced by the
// real one as soon as it has loaded; no surface imports the chunk's files by itself (build/entry-guard.ts fails the renderer
// build if the entry does).

import { fireAndForget } from "@/util/util";
import type { ReactNode } from "react";
import { useEffect, useSyncExternalStore } from "react";
import type { AgentStateInfo } from "../agent-state-model";
import type { AccountNamedProps } from "../suite/account-tag";
import type { PaneAccountView } from "./agent-accounts-model";
import { useAccountsActive } from "./agent-accounts-store";

type Surfaces = typeof import("./agent-accounts-surfaces");

let loaded: Surfaces = null;
let pending: Promise<void> = null;
const Listeners = new Set<() => void>();

// Loads the chunk once; a test awaits it before it renders a surface that needs it.
export function loadAccountSurfaces(): Promise<void> {
    if (pending == null) {
        pending = import("./agent-accounts-surfaces").then(
            (m) => {
                loaded = m;
                Listeners.forEach((listener) => listener());
            },
            (e) => {
                pending = null;
                throw e;
            }
        );
    }
    return pending;
}

function subscribe(listener: () => void): () => void {
    Listeners.add(listener);
    return () => Listeners.delete(listener);
}

function readLoaded(): Surfaces {
    return loaded;
}

// The surfaces, once loaded; asking for them while `wanted` starts the load.
function useAccountSurfaces(wanted: boolean): Surfaces {
    const surfaces = useSyncExternalStore(subscribe, readLoaded, readLoaded);
    useEffect(() => {
        if (wanted && surfaces == null) {
            fireAndForget(loadAccountSurfaces);
        }
    }, [wanted, surfaces]);
    return wanted ? surfaces : null;
}

// The scope that reads an agent's account once for its card (settings/agent-accounts-view.tsx). Its children draw first
// without it, then again inside it once the chunk has loaded.
export function AgentAccountScope({ info, children }: { info: AgentStateInfo; children: ReactNode }) {
    const active = useAccountsActive();
    const surfaces = useAccountSurfaces(active && !!info?.blockid);
    return surfaces ? <surfaces.AgentAccountScope info={info}>{children}</surfaces.AgentAccountScope> : <>{children}</>;
}

export function AgentAccountSlot(props: { place: "tag" | "row"; name: string }) {
    const surfaces = useAccountSurfaces(useAccountsActive());
    return surfaces ? <surfaces.AgentAccountSlot {...props} /> : null;
}

export function AgentStateLine({ sentence }: { sentence: string }) {
    const surfaces = useAccountSurfaces(useAccountsActive());
    return surfaces ? (
        <surfaces.AgentStateLine sentence={sentence} />
    ) : (
        <span className="mt-sb-acard-ss mt-sb-agent-ss">{sentence}</span>
    );
}

export function AgentReopenLink({ info }: { info: AgentStateInfo }) {
    const surfaces = useAccountSurfaces(useAccountsActive());
    return surfaces ? <surfaces.AgentReopenLink info={info} /> : null;
}

// The account in a pane's header: only mounted while the setting gives an agent two accounts (panel-header.tsx).
export function HeaderAccount({ blockId, account }: { blockId: string; account: PaneAccountView }) {
    const surfaces = useAccountSurfaces(true);
    return surfaces ? <surfaces.HeaderAccount blockId={blockId} account={account} /> : null;
}

// A menu row's account with its name: the name alone until the tag has loaded.
export function AccountNamed(props: AccountNamedProps) {
    const surfaces = useAccountSurfaces(true);
    if (surfaces) {
        return <surfaces.AccountNamed {...props} />;
    }
    return (
        <span className="df-acct-named">
            <span className="df-acct-name">{props.name}</span>
        </span>
    );
}
