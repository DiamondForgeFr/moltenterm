// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The notifications about a request MoltenTerm sent (#2149), told by Brokk with his face, on invented data: a request that
// expired, an agent that needs the developer, and one that is done. ?lang=fr shows them in French, ?theme=light in the light
// theme and ?brokk=0 as they are while he is hidden.

import { useState } from "react";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import {
    MoltentermNotification,
    notificationMessage,
    notificationTitle,
} from "../../moltenterm-shell/notifications-model";
import { ToastStack } from "../../moltenterm-shell/toast-stack";
import { Toasts } from "../../moltenterm-shell/toast-store";

import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import "../../moltenterm-shell/suite/button.css";

const query = new URLSearchParams(globalThis.location?.search);
if (query.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}
const language = query.get("lang");
if (language) {
    I18nModel.getInstance().setLanguageSetting(language);
}
const Shown = query.get("brokk") !== "0";

type Notice = Pick<MoltentermNotification, "id" | "kind" | "title" | "titletext" | "message" | "messagetext">;

const pr = { pr: "51" };
const Notices: Notice[] = [
    {
        id: "expired",
        kind: "info",
        title: "Jules could not take MoltenTerm's request",
        titletext: { code: "handoff.expired.title", vars: { receiver: "Jules" } },
        message: "Jules had no free moment for an hour. Bringing PR #51 up to date is still useful.",
        messagetext: {
            code: "handoff.still.message",
            parts: {
                reason: { code: "handoff.still.busy", vars: { receiver: "Jules" } },
                still: { code: "handoff.still.rebase", vars: pr },
            },
        },
    },
    {
        id: "needs",
        kind: "warning",
        title: "Jules needs you on #48 (PR #51)",
        titletext: {
            code: "notif.review.needsTitle",
            vars: { name: "Jules", number: "48" },
            parts: { pr: { code: "notif.review.prAside", vars: { number: "51" } } },
        },
        message:
            language === "fr"
                ? "Le conflit touche l'arrondi du total. Je garde celui de main, ou le vôtre ?"
                : "The conflict is on how the total is rounded. Do I keep the one of main, or yours?",
    },
    {
        id: "done",
        kind: "success",
        title: "#48 (PR #51) is up to date",
        titletext: {
            code: "notif.review.rebasedTitle",
            vars: { number: "48" },
            parts: { pr: { code: "notif.review.prAside", vars: { number: "51" } } },
        },
        message: "Jules brought it up to date with main, and it is ready for review.",
        messagetext: { code: "notif.review.rebased", vars: { name: "Jules", base: "main" } },
    },
];

function push(one: Notice) {
    const notice = { ...one, boss: true };
    const words = () => ({
        title: notificationTitle(notice as MoltentermNotification, undefined, Shown),
        message: notificationMessage(notice as MoltentermNotification),
    });
    Toasts.getInstance().push({ id: notice.id, kind: notice.kind, boss: Shown, ...words(), text: words, stays: true });
}

export function BrokkNoticesPreview() {
    useState(() => Notices.forEach(push));
    return (
        <div className="h-[420px] bg-surface-0 p-6 text-primary" data-testid="brokk-notices-preview">
            <ToastStack onOpenCenter={() => {}} />
        </div>
    );
}
