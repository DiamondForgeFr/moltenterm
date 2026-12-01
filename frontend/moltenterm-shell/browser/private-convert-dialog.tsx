// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The confirmation of "Go private" and "Go discreet" (#2727): an open page moves to a session of its own. It says what
// the page loses (the form in progress and its place in the page, the sharing with an agent), offers to erase what
// MoltenTerm already kept of the page (on by default), and for the discreet mode names what is copied and what can go
// wrong with it. Cancel is the default and Escape answers like it; nothing moves before the confirmation. Going back to
// normal asks nothing: nothing is lost that the page cannot load again.

import { useState } from "react";
import { DialogFrame } from "../dialog-frame";
import { useT } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { Callout } from "../suite/labels";
import { CheckRow } from "../suite/suite";
import { ModeDiscreet, type PrivateMode } from "./private-page";

export type PrivateConvertAnswer = { confirmed: boolean; eraseTraces: boolean };

// to: the mode the page moves to. host: the site the page shows. sharedWith: the agent the developer shared the page with,
// or "". openedBy: the agent that opened the page itself, or "". Either way the agent loses the page.
export type PrivateConvertAsk = {
    to: PrivateMode;
    host: string;
    sharedWith: string;
    openedBy: string;
    answer: (result: PrivateConvertAnswer) => void;
};

export function PrivateConvertDialog({ ask }: { ask: PrivateConvertAsk }) {
    const t = useT();
    const [erase, setErase] = useState(true);
    const discreet = ask.to === ModeDiscreet;
    const site = ask.host || t("browser.private.shareThisPage");
    const done = (confirmed: boolean) => ask.answer({ confirmed, eraseTraces: erase });
    return (
        <DialogFrame
            role="browser-private-convert"
            title={t(discreet ? "browser.private.confirmDiscreetTitle" : "browser.private.confirmPrivateTitle")}
            onEscape={() => done(false)}
            buttons={
                <>
                    <MoltenButton
                        type="button"
                        onClick={() => done(false)}
                        autoFocus
                        data-testid="private-convert-cancel"
                    >
                        {t("common.cancel")}
                    </MoltenButton>
                    <MoltenButton
                        type="button"
                        variant="primary"
                        onClick={() => done(true)}
                        data-testid="private-convert-confirm"
                    >
                        {t(discreet ? "browser.private.confirmDiscreet" : "browser.private.confirmPrivate")}
                    </MoltenButton>
                </>
            }
        >
            <p>
                {t(discreet ? "browser.private.confirmDiscreetBody" : "browser.private.confirmPrivateBody", { site })}
            </p>
            <ul className="list-disc pl-5 text-secondary" data-testid="private-convert-list">
                {discreet ? <li>{t("browser.private.confirmDiscreetCopy", { site })}</li> : null}
                <li>{t("browser.private.confirmLost")}</li>
                {ask.sharedWith ? <li>{t("browser.private.confirmSharingEnds", { name: ask.sharedWith })}</li> : null}
                {ask.openedBy ? <li>{t("browser.private.confirmAgentEnds", { name: ask.openedBy })}</li> : null}
            </ul>
            <CheckRow
                checked={erase}
                onChange={setErase}
                label={t("browser.private.eraseTraces")}
                description={t("browser.private.eraseTracesHint")}
                descriptionWraps
            />
            {discreet ? (
                <Callout tone="warning" plain data-testid="private-convert-risk">
                    {t("browser.private.discreetRisk")}
                </Callout>
            ) : null}
        </DialogFrame>
    );
}
