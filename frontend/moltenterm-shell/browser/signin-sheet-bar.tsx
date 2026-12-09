// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The address row of the browser pane of a sign-in sheet (FR-ACCT-002, #2904), in place of the panel's navigation row: the
// pane has no header to move, magnify or close, and the developer does not browse in it. It shows where the page is, the
// way the lock tells a secure address, and nothing to type into.

import { Globe, Lock } from "lucide-react";
import { useT } from "../i18n/i18n";

// The address as the row shows it: the site on its own, then the rest of the address, which the row cuts.
export function sheetAddressParts(url: string): { host: string; rest: string; secure: boolean } {
    try {
        const parsed = new URL(url);
        if (parsed.host === "") {
            return { host: url, rest: "", secure: false };
        }
        const rest = `${parsed.pathname === "/" ? "" : parsed.pathname}${parsed.search}`;
        return { host: parsed.host, rest, secure: parsed.protocol === "https:" };
    } catch {
        return { host: url ?? "", rest: "", secure: false };
    }
}

export function SignInSheetBar({ url }: { url: string }) {
    const t = useT();
    const { host, rest, secure } = sheetAddressParts(url);
    const Icon = secure ? Lock : Globe;
    return (
        <div
            className="mt-signin-url"
            data-testid="signin-sheet-url"
            data-secure={secure ? "" : undefined}
            data-tip={url || undefined}
        >
            <Icon aria-hidden />
            <span className="mt-signin-url-text" aria-label={t("browser.signInSheet.address")}>
                <span className="host">{host}</span>
                {rest}
            </span>
        </div>
    );
}
