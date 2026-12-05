// Copyright 2025, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0
// MOLTENTERM-PATCH (#805): private app sessions and registered-frame caller credentials.

import { configurePrivilegedIpc, onAppIpc } from "./moltenterm-privileged-ipc"; // MOLTENTERM-PATCH (#806)
import { app, session } from "electron";
import { liveWebContentsFromId } from "./moltenterm-webcontents-id"; // MOLTENTERM-PATCH (#928)
import { randomBytes } from "node:crypto";
import path from "node:path";
import { getWebServerEndpoint, getWSServerEndpoint } from "../frontend/util/endpoints";
import { configureNativeFetchPolicy } from "../frontend/util/fetchutil";
import { getElectronAppBasePath, isDevVite } from "./emain-platform";
import {
    AppSessionPartition,
    CallerHeader,
    callerProof,
    CallerProofHeader,
    isBackendDestination,
    permitsCredentialResource,
    stripBackendCredentials,
    TrustedAppCallers,
} from "./moltenterm-app-auth-policy";
import { allowsWebviewPartition } from "./moltenterm-private-sessions"; // MOLTENTERM-PATCH (#2727)
import { hardenWebviewAttach, webviewPreloadFile } from "./moltenterm-webview-attach-policy"; // MOLTENTERM-PATCH (#1961)
import {
    type AppCspDeps,
    appCspHeaders,
    configureAppCsp,
    CspViolationLog,
    cspModeFromEnv,
    isBuilderContents,
} from "./moltenterm-app-csp"; // MOLTENTERM-PATCH (#1977)
import { AppDocumentUrl, appCodeCacheDir, installAppScheme } from "./moltenterm-app-scheme"; // MOLTENTERM-PATCH (#2847)

const AuthKeyHeader = "X-AuthKey";
export const WaveAuthKeyEnv = "WAVETERM_AUTH_KEY";
export const AuthKey = crypto.randomUUID();
export const CallerSecret = randomBytes(32).toString("hex");
export const AppOrigin = isDevVite ? new URL(process.env.ELECTRON_RENDERER_URL).origin : "";
const trustedAppCallers = new TrustedAppCallers();
configurePrivilegedIpc(isTrustedAppSender);
const configuredSessions = new WeakSet<Electron.Session>();
const policySessions = new WeakSet<Electron.Session>(); // MOLTENTERM-PATCH (#1977)
const cspViolations = new CspViolationLog((line) => console.log(line)); // MOLTENTERM-PATCH (#1977)
const rendererProof = callerProof(CallerSecret, "renderer");
const mainProof = callerProof(CallerSecret, "main");

export function nativeBackendHeaders(): Record<string, string> {
    return { [AuthKeyHeader]: AuthKey, [CallerHeader]: "main", [CallerProofHeader]: mainProof };
}

configureNativeFetchPolicy((url, init) => {
    const headers = new Headers(init.headers);
    for (const name of [AuthKeyHeader, CallerHeader, CallerProofHeader]) headers.delete(name);
    if (!isBackendDestination(url, [getWebServerEndpoint()])) return { ...init, headers };
    for (const [name, value] of Object.entries(nativeBackendHeaders())) headers.set(name, value);
    // Never forward a privileged request to a redirect target, including another local service.
    return { ...init, headers, redirect: "error" };
});

// MOLTENTERM-PATCH (#2847): the packaged page is served by the app scheme, not loaded from a file.
export function getAppDocumentUrl(): string {
    return isDevVite ? `${process.env.ELECTRON_RENDERER_URL}/index.html` : AppDocumentUrl;
}

export function getTrustedAppSession(): Electron.Session {
    const appSession = session.fromPartition(AppSessionPartition);
    configureAuthKeyRequestInjection(appSession);
    configureAppContentSecurityPolicy(appSession); // MOLTENTERM-PATCH (#1977)
    configureAppScheme(appSession); // MOLTENTERM-PATCH (#2847)
    return appSession;
}

// MOLTENTERM-PATCH (#1977): the app page's Content-Security-Policy, set on the private app session's responses.
function configureAppContentSecurityPolicy(appSession: Electron.Session) {
    if (policySessions.has(appSession)) return;
    policySessions.add(appSession);
    configureAppCsp(appSession, appCspDeps());
}

function appCspDeps(): AppCspDeps {
    return {
        webEndpoint: getWebServerEndpoint,
        wsEndpoint: getWSServerEndpoint,
        devOrigin: AppOrigin,
        reportOnly: cspModeFromEnv(process.env, !!isDevVite) === "report-only",
        isBuilder: isBuilderContents,
    };
}

// MOLTENTERM-PATCH (#2847): the app scheme serves the built page on the private app session, and on no other. Under the
// dev server the page is the server's, and the scheme has no handler at all.
function configureAppScheme(appSession: Electron.Session) {
    if (isDevVite) return;
    const csp = appCspDeps();
    installAppScheme(appSession, {
        root: path.join(getElectronAppBasePath(), "frontend"),
        securityHeaders: () => appCspHeaders(csp),
        codeCacheDir: appCodeCacheDir(app.getPath("userData")),
    });
}

export function isTrustedAppSender(event: Pick<Electron.IpcMainEvent, "sender" | "senderFrame">): boolean {
    return trustedAppCallers.allows(event.sender, event.senderFrame);
}

export function registerTrustedAppContents(contents: Electron.WebContents): void {
    const appSession = getTrustedAppSession();
    if (contents.session !== appSession) throw new Error("Application contents must use the private app session");
    trustedAppCallers.register(contents, appSession, getAppDocumentUrl());
    contents.once("destroyed", () => trustedAppCallers.forget(contents));
    contents.on("console-message", (event) => cspViolations.note(event.message)); // MOLTENTERM-PATCH (#1977)
    contents.on("will-attach-webview", (event, preferences, params) => {
        const partition = params.partition || "";
        if (partition === AppSessionPartition || partition === `persist:${AppSessionPartition}`) {
            event.preventDefault();
            return;
        }
        // MOLTENTERM-PATCH (#2727): a private session is only the one Electron main made for the panel: no other private
        // name, and never one kept on disk (a `persist:` name).
        if (!allowsWebviewPartition(partition)) {
            event.preventDefault();
            return;
        }
        // MOLTENTERM-PATCH (#1961): no Node, isolated, sandboxed, and only MoltenTerm's page preload, whatever the tag
        // asked for; script and engine URLs never attach.
        if (!hardenWebviewAttach(preferences as any, params, webviewPreloadFile(getElectronAppBasePath()))) {
            event.preventDefault();
            return;
        }
        // Default guests retain the existing default persistent browsing session; custom partitions stay intact.
        delete preferences.session;
        preferences.partition = partition;
    });
}

onAppIpc("get-auth-key", (event) => {
    event.returnValue = AuthKey;
});

export function configureAuthKeyRequestInjection(session: Electron.Session) {
    if (configuredSessions.has(session)) return;
    configuredSessions.add(session);
    const filter: Electron.WebRequestFilter = {
        // Strip credentials on redirected/external requests too; only exact backend origins can receive them.
        urls: ["<all_urls>"],
    };
    session.webRequest.onBeforeSendHeaders(filter, (details, callback) => {
        // MOLTENTERM-PATCH (#928): a throw here is an uncaught exception that quits the app, and a request whose
        // callback never runs hangs; a failure sends the request on without credentials.
        let headers: Record<string, string>;
        try {
            headers = requestHeadersFor(details);
        } catch (e) {
            console.error("auth key header hook failed, sending the request without credentials", e);
            headers = stripBackendCredentials(details.requestHeaders);
        }
        callback({ requestHeaders: headers });
    });
}

function requestHeadersFor(details: Electron.OnBeforeSendHeadersListenerDetails): Record<string, string> {
    const headers = stripBackendCredentials(details.requestHeaders);
    // MOLTENTERM-PATCH (#928): service workers, main's net, downloads and requests of a destroyed tab view carry no
    // webContentsId; a null caller is never trusted.
    const contents = liveWebContentsFromId(details.webContentsId);
    if (
        isBackendDestination(details.url, [getWebServerEndpoint(), getWSServerEndpoint()]) &&
        permitsCredentialResource(details.resourceType) &&
        trustedAppCallers.allows(contents, details.frame)
    ) {
        headers[AuthKeyHeader] = AuthKey;
        headers[CallerHeader] = "renderer";
        headers[CallerProofHeader] = rendererProof;
    }
    return headers;
}
