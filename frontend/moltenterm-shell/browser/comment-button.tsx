// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Comment button of the web page panel (FR-BRW-017 AC23, DS-BRW-024, #2422): a speech bubble with a plus, always shown
// right after Back and Forward, in no focus-only or folding group, so the developer sees at any time that commenting is
// possible. It is pressed while the mode is on and carries the number of comments pending; a click while it is on leaves
// the mode (the layer asks before comments would be lost). The tooltip names the shortcut with the glyphs of the platform.

import { isMacOS } from "@/util/platformutil";
import { cn } from "@/util/util";
import { useAtomValue } from "jotai";
import { MessageSquarePlus } from "lucide-react";
import { useT, useTCount } from "../i18n/i18n";
import { formatShortcutById } from "../shortcuts/format";
import { MoltenButton } from "../suite/button";
import { annotateState, type AnnotateSession } from "./annotate-session";
import type { LocalPages } from "./local-page";

export type CommentTab = { id: string; url: string; engine?: string; allowed?: boolean };

// remembered: the files the developer chose to always open (browser:localpages), which the ask of FR-BRW-014 no longer
// holds back.
export function CommentButton({
    session,
    tab,
    remembered,
    onStart,
}: {
    session: AnnotateSession;
    tab: CommentTab;
    remembered?: LocalPages;
    onStart: () => void;
}) {
    const t = useT();
    const tc = useTCount();
    const opens = useAtomValue(session.openAtom);
    const counts = useAtomValue(session.countsAtom);
    if (tab == null) {
        return null;
    }
    const state = annotateState(tab, remembered ?? null);
    const usable = state === "ready";
    const on = opens.some((open) => open.tabId === tab.id);
    const count = counts[tab.id] ?? 0;
    const shortcut = formatShortcutById(isMacOS() ? "browser-annotate" : "browser-annotate-other");
    const label = t("browser.annotate.button");
    return (
        <MoltenButton
            type="button"
            variant="icon"
            aria-label={count > 0 ? `${label}, ${tc("browser.annotate.tray.zones", count)}` : label}
            aria-pressed={on}
            aria-disabled={!usable}
            data-tip={
                usable
                    ? t("browser.annotate.buttonTitle", { shortcut })
                    : t(state === "ask" ? "browser.annotate.buttonAsk" : "browser.annotate.buttonOff")
            }
            onClick={() => {
                if (!usable) {
                    return;
                }
                if (on) {
                    session.leave(tab.id);
                } else {
                    onStart();
                }
            }}
            data-testid="browser-annotate-button"
            active={on}
            className={cn("relative", !usable && "opacity-40")}
        >
            <MessageSquarePlus size={14} strokeWidth={2} aria-hidden />
            {count > 0 ? (
                <span
                    aria-hidden
                    className="absolute -top-1 -right-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-[var(--mt-action)] px-1 text-10 leading-none font-semibold text-white"
                    data-testid="browser-annotate-count-badge"
                >
                    {count}
                </span>
            ) : null}
        </MoltenButton>
    );
}
