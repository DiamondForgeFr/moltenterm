// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The confirmations of private pages (#2727). Handing a private page to an agent, to read it or to comment on it, asks
// first and names what the agent will see: the page is open with a session of its own that MoltenTerm otherwise keeps
// from every agent. Cancel is the default and Escape answers like it; nothing is shared before the confirmation.

import { DialogFrame } from "../dialog-frame";
import { useT } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";

export type PrivateAskKind = "share" | "comment";

// The developer's yes to a private page's question (#2727), kept by whoever goes on to share it: a share that asked for no
// question, or whose page changed session since, has none. Only the dialog gives one (askPrivate in the panel's model).
export type PrivateGrant = { epoch: number };

// What the dialog is asked about: the agent (share), the site the page shows, and the answer to give back.
export type PrivateAsk = {
    kind: PrivateAskKind;
    name: string;
    host: string;
    answer: (confirmed: boolean) => void;
};

export function PrivateAskDialog({ ask }: { ask: PrivateAsk }) {
    const t = useT();
    const comment = ask.kind === "comment";
    const host = ask.host || t("browser.private.shareThisPage");
    return (
        <DialogFrame
            role="browser-private-ask"
            title={comment ? t("browser.private.commentTitle") : t("browser.private.shareTitle", { name: ask.name })}
            onEscape={() => ask.answer(false)}
            buttons={
                <>
                    <MoltenButton
                        type="button"
                        onClick={() => ask.answer(false)}
                        autoFocus
                        data-testid="private-ask-cancel"
                    >
                        {t("common.cancel")}
                    </MoltenButton>
                    <MoltenButton
                        type="button"
                        variant="primary"
                        onClick={() => ask.answer(true)}
                        data-testid="private-ask-confirm"
                    >
                        {t(comment ? "browser.private.commentConfirm" : "browser.private.shareConfirm")}
                    </MoltenButton>
                </>
            }
        >
            {comment ? (
                <p>{t("browser.private.commentBody", { host })}</p>
            ) : (
                <>
                    <p>{t("browser.private.shareCan", { name: ask.name })}</p>
                    <ul className="list-disc pl-5 text-secondary" data-testid="private-ask-list">
                        <li>{t("browser.private.shareRead", { host })}</li>
                        <li>{t("browser.private.shareAct")}</li>
                        <li>{t("browser.private.shareOpen")}</li>
                    </ul>
                </>
            )}
            <p className="text-secondary">{t("browser.private.shareKept")}</p>
        </DialogFrame>
    );
}
