// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The library's Settings with its molten reveal (#1407, #1549), on invented data, so the reveal can be looked at without
// an app instance (#2681): the library opens on Overview, then the tab ?section=<id> (appearance by default) is clicked,
// as the developer does, and the reveal runs from its chip into the section. ?at=<ms> stops every animation of the
// library at that time of the reveal, so a screenshot shows the molten on its way; without it the reveal plays.
// ?theme=light, ?lang=fr, ?reduced=1 (the reduced motion setting on: the cards fade in, no channel).

import { getAtoms } from "@/app/store/global-atoms";
import { globalStore } from "@/app/store/jotaiStore";
import { useEffect } from "react";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import { Library } from "../../moltenterm-shell/library/library";
import { LibraryPrefs } from "../../moltenterm-shell/library/library-prefs";
import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import "../../moltenterm-shell/suite/button.css";

const query = new URLSearchParams(globalThis.location?.search);
if (query.get("lang")) {
    I18nModel.getInstance().setLanguageSetting(query.get("lang"));
}
if (query.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}
if (query.get("reduced") === "1") {
    globalStore.set(getAtoms().fullConfigAtom, { settings: { "window:reducedmotion": true } } as FullConfigType);
}
const Section = query.get("section") ?? "appearance";
const At = query.get("at") != null ? Number(query.get("at")) : null;

// Every animation of the library (the reveal's pieces, the channels' ambient flow) held at `at` ms.
function holdAt(root: Element, at: number) {
    for (const a of root.ownerDocument.getAnimations()) {
        const target = (a.effect as KeyframeEffect)?.target;
        if (target == null || !root.contains(target)) {
            continue;
        }
        a.pause();
        a.currentTime = at;
    }
}

export function SettingsRevealPreview() {
    useEffect(() => {
        LibraryPrefs.getInstance().setSettingsTab(null);
        const open = window.setTimeout(() => {
            const root = document.querySelector(".mt-lib");
            const tab = root?.querySelector<HTMLElement>(`.mt-lib-set[data-section="${Section}"]`);
            tab?.click();
            if (At == null || root == null) {
                return;
            }
            requestAnimationFrame(() => {
                holdAt(root, At);
                root.setAttribute("data-preview-held", String(At));
            });
        }, 400);
        return () => window.clearTimeout(open);
    }, []);
    return <Library section="settings" entries={[]} onApps={() => {}} />;
}
