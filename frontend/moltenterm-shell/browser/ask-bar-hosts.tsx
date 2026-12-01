// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { useAtomValue, type Atom } from "jotai";
import { lazy, Suspense } from "react";
import type { BrowserAgentModel } from "./browser-agent";
import { ClientCertificateModel } from "./client-certificate-store";
import { HttpAuthModel } from "./http-auth-store";
import type { PrivateConvertAsk } from "./private-convert-dialog";
import type { PrivateAsk } from "./private-page-dialog";
import { SitePermissionModel } from "./site-permission-store";

// Loaded on demand: these bars only show once a page asks (a site permission, a client certificate, a sign-in), so their
// code stays out of the JS every tab view loads up front (NFR-PERF-003, bundle.initialJsMB). Their click guard starts when
// they mount, after the load.
const SitePermissionBar = lazy(() => import("./site-permission-bar").then((m) => ({ default: m.SitePermissionBar })));
const ClientCertificateBar = lazy(() =>
    import("./client-certificate-bar").then((m) => ({ default: m.ClientCertificateBar }))
);
const HttpAuthDialog = lazy(() => import("./http-auth-dialog").then((m) => ({ default: m.HttpAuthDialog })));

// The confirmation before a private page is handed to an agent (#2727): loaded the first time one is asked.
const PrivateAskDialog = lazy(() => import("./private-page-dialog").then((m) => ({ default: m.PrivateAskDialog })));

export function PrivateAskHost({ atom }: { atom: Atom<PrivateAsk> }) {
    const ask = useAtomValue(atom);
    if (ask == null) {
        return null;
    }
    return (
        <Suspense fallback={null}>
            <PrivateAskDialog ask={ask} />
        </Suspense>
    );
}

// The confirmation before an open page moves to a private or discreet session (#2727): loaded the first time one is asked.
const PrivateConvertDialog = lazy(() =>
    import("./private-convert-dialog").then((m) => ({ default: m.PrivateConvertDialog }))
);

export function PrivateConvertHost({ atom }: { atom: Atom<PrivateConvertAsk> }) {
    const ask = useAtomValue(atom);
    if (ask == null) {
        return null;
    }
    return (
        <Suspense fallback={null}>
            <PrivateConvertDialog ask={ask} />
        </Suspense>
    );
}

export function SitePermissionHost({ permissions, tabId }: { permissions: SitePermissionModel; tabId: string }) {
    const asks = useAtomValue(permissions.asksAtom);
    if (!(asks[tabId]?.length > 0)) {
        return null;
    }
    return (
        <Suspense fallback={null}>
            <SitePermissionBar permissions={permissions} tabId={tabId} />
        </Suspense>
    );
}

export function ClientCertificateHost({
    certificates,
    tabId,
}: {
    certificates: ClientCertificateModel;
    tabId: string;
}) {
    const asks = useAtomValue(certificates.asksAtom);
    if (!(asks[tabId]?.length > 0)) {
        return null;
    }
    return (
        <Suspense fallback={null}>
            <ClientCertificateBar certificates={certificates} tabId={tabId} />
        </Suspense>
    );
}

// The sign-in a page behind HTTP authentication asks for (#2726): a card over the page area, so it is mounted in the
// panel's pages, not in the slot of the bars.
export function HttpAuthHost({
    httpAuth,
    agents,
    tabId,
    focused,
}: {
    httpAuth: HttpAuthModel;
    agents: BrowserAgentModel;
    tabId: string;
    focused: boolean;
}) {
    const asks = useAtomValue(httpAuth.asksAtom);
    if (!(asks[tabId]?.length > 0)) {
        return null;
    }
    return (
        <Suspense fallback={null}>
            <HttpAuthDialog httpAuth={httpAuth} agents={agents} tabId={tabId} focused={focused} />
        </Suspense>
    );
}
