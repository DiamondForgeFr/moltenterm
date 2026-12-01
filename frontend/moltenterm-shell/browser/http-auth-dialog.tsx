// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The HTTP sign-in dialog of the browser panel (#2726): a page, or the proxy it goes through, answered 401 or 407 and
// asks for a user name and a password. The question is a card over the page area only (PaneOverlay, the way the file
// confinement question is asked): the panel's row stays in sight, and so does the rest of the window. Sign in gives the
// credentials to that one request; Cancel, Escape, the closed tab, another page or no answer for five minutes cancel it
// and the page shows what the server sent. Like the other bars it takes no focus the panel did not have, and an answer
// within a moment of its appearing is ignored, so a click or a key meant for the page cannot answer it. The question is a
// surface of the window, outside the page: nothing a page or an agent drives can reach it. The password lives in this
// component's state only, and leaves it once, for main.

import { cn } from "@/util/util";
import { useAtomValue } from "jotai";
import { KeyRound, Network } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { agentCallName } from "../agent-state-model";
import { DialogFrameClass } from "../dialog-frame";
import { t as translate, useT } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { TextField } from "../suite/fields";
import { Callout } from "../suite/labels";
import { PaneOverlay } from "../suite/pane-overlay";
import { AgentTab, answerTooSoon, BrowserAgentModel, controlBarView } from "./browser-agent";
import {
    HttpAuthAsk,
    HttpAuthDismiss,
    httpAuthFocusTarget,
    httpAuthKeyAction,
    HttpAuthSignIn,
    httpAuthView,
    MaxCredentialLength,
} from "./http-auth";
import { HttpAuthModel } from "./http-auth-store";

// A sentence with one placeholder that holds a piece of markup (the host in monospace): the translation is worded with a
// marker where the piece goes, and split there, so the text stays text and the piece stays the dialog's own.
const Marker = "\u0001";

function sentenceAround(
    key: string,
    name: string,
    vars: Record<string, string>,
    piece: React.ReactNode
): React.ReactNode {
    const [before, after] = translate(key, { ...vars, [name]: Marker }).split(Marker);
    if (after == null) {
        return before;
    }
    return (
        <>
            {before}
            {piece}
            {after}
        </>
    );
}

function Host({ children, scheme }: { children: string; scheme?: string }) {
    return (
        <span className="font-mono text-11 text-primary [overflow-wrap:anywhere]" data-testid="http-auth-host">
            {scheme != null ? <span className="text-muted">{scheme}://</span> : null}
            {children}
        </span>
    );
}

// The words of one question, for the dialog and for the tests: the sentence that names the host, the notes under it.
export function HttpAuthText({ ask, agentName }: { ask: HttpAuthAsk; agentName: string }) {
    const t = useT();
    const view = httpAuthView(ask);
    const sentence = ask.proxy
        ? sentenceAround(view.sentenceKey, "proxy", {}, <Host>{ask.host}</Host>)
        : sentenceAround(view.sentenceKey, "origin", {}, <Host scheme={ask.scheme}>{ask.host}</Host>);
    return (
        <>
            <p className="text-secondary [overflow-wrap:anywhere]" data-testid="http-auth-sentence">
                {sentence}
            </p>
            {view.refusedKey !== "" ? (
                <Callout tone="danger" compact role="alert" data-testid="http-auth-refused">
                    {t(view.refusedKey, { left: ask.left })}
                </Callout>
            ) : null}
            {view.insecure ? (
                <Callout tone="warning" compact data-testid="http-auth-insecure">
                    {t("browser.httpAuth.insecure")}
                </Callout>
            ) : null}
            {view.proxyNote ? (
                <Callout tone="info" compact data-testid="http-auth-proxy-note">
                    {ask.site !== ""
                        ? sentenceAround("browser.httpAuth.proxyNote", "site", {}, <Host>{ask.site}</Host>)
                        : t("browser.httpAuth.proxyNoteBare")}
                </Callout>
            ) : null}
            {agentName !== "" ? (
                <Callout tone="info" compact busy data-testid="http-auth-agent-waiting">
                    {t("browser.httpAuth.agentWaiting", { name: agentName })}
                </Callout>
            ) : null}
        </>
    );
}

// What the buttons and the keys do. An answer within a moment of the dialog's appearing is ignored, so a click or a key
// meant for what was there before cannot answer it (the other bars of the panel do the same). The credentials are read
// when the answer is given, from the dialog's own state, and handed to the model once; clear runs after.
export function makeAnswerer(
    model: Pick<HttpAuthModel, "answer">,
    ask: Pick<HttpAuthAsk, "requestid">,
    shownAt: number,
    read: () => { user: string; pass: string },
    clear: () => void,
    now: () => number = Date.now
): (decision: string) => void {
    return (decision) => {
        if (answerTooSoon(shownAt, now())) {
            return;
        }
        if (decision !== HttpAuthSignIn) {
            model.answer(ask.requestid, HttpAuthDismiss);
            return;
        }
        const { user, pass } = read();
        model.answer(ask.requestid, HttpAuthSignIn, user, pass);
        clear();
    };
}

// Enter in a field signs in, Escape anywhere in the dialog cancels; Enter on a button is the button's own.
export function onDialogKey(
    e: Pick<React.KeyboardEvent, "key" | "target" | "nativeEvent" | "preventDefault" | "stopPropagation">,
    answer: (decision: string) => void
): void {
    const action = httpAuthKeyAction(e.key, e.nativeEvent?.isComposing === true);
    if (action == null || (action === "submit" && (e.target as HTMLElement)?.tagName !== "INPUT")) {
        return;
    }
    e.preventDefault();
    e.stopPropagation();
    answer(action === "submit" ? HttpAuthSignIn : HttpAuthDismiss);
}

function HttpAuthCard({
    model,
    ask,
    agentName,
    focused,
}: {
    model: HttpAuthModel;
    ask: HttpAuthAsk;
    agentName: string;
    focused: boolean;
}) {
    const t = useT();
    const view = httpAuthView(ask);
    const userId = useId();
    const passId = useId();
    const sentenceId = useId();
    const [user, setUser] = useState(ask.user);
    const [pass, setPass] = useState("");
    const shownAt = useRef(Date.now());
    const userRef = useRef<HTMLInputElement>(null);
    const passRef = useRef<HTMLInputElement>(null);
    useLayoutEffect(() => {
        const target = httpAuthFocusTarget(view, focused);
        if (target != null) {
            (target === "password" ? passRef : userRef).current?.focus({ preventScroll: true });
        }
    }, [ask.requestid]);
    const answer = makeAnswerer(
        model,
        ask,
        shownAt.current,
        () => ({ user, pass }),
        () => setPass("")
    );
    const Icon = ask.proxy ? Network : KeyRound;
    return (
        <PaneOverlay tone="dim" level={10} data-testid="http-auth-overlay">
            <div
                role="dialog"
                aria-modal="false"
                aria-label={t("browser.httpAuth.aria", { host: ask.host })}
                aria-describedby={sentenceId}
                data-testid="http-auth-dialog"
                className={cn(
                    DialogFrameClass,
                    "molten-browser-httpauth flex w-full max-w-[380px] flex-col gap-2 p-4 text-12 text-primary"
                )}
                onKeyDown={(e) => onDialogKey(e, answer)}
            >
                <div className="flex items-center gap-2">
                    <Icon className="h-3.5 w-3.5 shrink-0 text-secondary" strokeWidth={2} aria-hidden={true} />
                    <div className="text-13 leading-5 font-semibold" role="heading" aria-level={2}>
                        {t(view.titleKey)}
                    </div>
                </div>
                <div id={sentenceId} className="contents">
                    <HttpAuthText ask={ask} agentName={agentName} />
                </div>
                <div className="flex flex-col gap-1">
                    <label htmlFor={userId} className="text-11 text-secondary">
                        {t("browser.httpAuth.user")}
                    </label>
                    <TextField
                        id={userId}
                        ref={userRef}
                        value={user}
                        onChange={(e) => setUser(e.target.value)}
                        maxLength={MaxCredentialLength}
                        autoComplete="off"
                        autoCapitalize="off"
                        spellCheck={false}
                        data-testid="http-auth-user"
                    />
                </div>
                <div className="flex flex-col gap-1">
                    <label htmlFor={passId} className="text-11 text-secondary">
                        {t("browser.httpAuth.password")}
                    </label>
                    <TextField
                        id={passId}
                        ref={passRef}
                        type="password"
                        value={pass}
                        onChange={(e) => setPass(e.target.value)}
                        maxLength={MaxCredentialLength}
                        autoComplete="off"
                        autoCapitalize="off"
                        spellCheck={false}
                        data-testid="http-auth-password"
                    />
                </div>
                <div className="mt-2 flex flex-wrap justify-end gap-2">
                    <MoltenButton
                        type="button"
                        variant="secondary"
                        data-testid="http-auth-cancel"
                        onClick={() => answer(HttpAuthDismiss)}
                    >
                        {t("common.cancel")}
                    </MoltenButton>
                    <MoltenButton
                        type="button"
                        variant="primary"
                        data-testid="http-auth-submit"
                        onClick={() => answer(HttpAuthSignIn)}
                    >
                        {t("browser.httpAuth.submit")}
                    </MoltenButton>
                </div>
            </div>
        </PaneOverlay>
    );
}

// The name of the agent that drives the tab and waits for the developer, or "": a tab the developer took over waits for
// nobody.
export function waitingAgentName(tab: AgentTab, fallback: string): string {
    const bar = controlBarView(tab);
    return bar != null && !bar.takenOver ? agentCallName(tab, fallback) : "";
}

export function HttpAuthDialog({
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
    const t = useT();
    const asks = useAtomValue(httpAuth.asksAtom);
    const agentTabs = useAtomValue(agents.tabsAtom);
    const ask = asks[tabId]?.[0] ?? null;
    if (ask == null) {
        return null;
    }
    return (
        <HttpAuthCard
            key={ask.requestid}
            model={httpAuth}
            ask={ask}
            agentName={waitingAgentName(agentTabs[tabId], t("browser.agent.anAgent"))}
            focused={focused}
        />
    );
}
