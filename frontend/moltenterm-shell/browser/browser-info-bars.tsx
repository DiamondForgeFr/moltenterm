// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The calm bars under the navigation row: a notice with its dismiss button, and the note that says which engine a
// search used (#2312).

import { uxCloseBlock } from "@/app/store/keymodel";
import { fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { useT } from "../i18n/i18n";
import { openSettingsKey } from "../settings/settings-open";
import { MoltenButton } from "../suite/button";
import type { BrowserViewModel } from "./browser-view-model";
import { DefaultSearchSettingKey } from "./search-engine";

export function BrowserNotice({ model }: { model: BrowserViewModel }) {
    const t = useT();
    const notice = useAtomValue(model.noticeAtom);
    if (!notice) {
        return null;
    }
    return (
        <div
            role="status"
            className="molten-browser-notice flex shrink-0 items-center gap-2 border-b border-border px-2 py-1 text-12 text-secondary"
        >
            <i className="fa fa-solid fa-circle-info shrink-0 text-[var(--mt-state-info)]" />
            <span className="min-w-0 flex-1">{notice}</span>
            <MoltenButton
                type="button"
                variant="ghost"
                aria-label={t("common.dismiss")}
                onClick={() => model.dismissNotice()}
                className="shrink-0 px-1 py-0"
            >
                <i className="fa fa-solid fa-xmark text-11" />
            </MoltenButton>
        </div>
    );
}

// MoltenTerm restarted since this private page last ran (#2727): its session was erased and its address never kept, so
// it opens on its start page. The way to close it is in the note.
export function PrivateRestartNote({ model }: { model: BrowserViewModel }) {
    const t = useT();
    const restarted = useAtomValue(model.restartedAtom);
    if (!restarted) {
        return null;
    }
    return (
        <div
            role="status"
            data-testid="browser-private-restarted"
            className="molten-browser-notice flex shrink-0 items-center gap-2 border-b border-border px-2 py-1 text-12 text-secondary"
        >
            <i className="fa fa-solid fa-circle-info shrink-0 text-[var(--mt-state-info)]" />
            <span className="min-w-0 flex-1">
                {t("browser.private.restarted")}
                {" · "}
                <MoltenButton type="button" variant="link" tone="accent" onClick={() => uxCloseBlock(model.blockId)}>
                    {t("browser.private.closePage")}
                </MoltenButton>
            </span>
            <MoltenButton
                type="button"
                variant="ghost"
                aria-label={t("common.dismiss")}
                onClick={() => model.dismissRestarted()}
                className="shrink-0 px-1 py-0"
            >
                <i className="fa fa-solid fa-xmark text-11" />
            </MoltenButton>
        </div>
    );
}

// "Searches use Brave Search · Change" (#2312): calm, one line, with the way to Settings › Browser; never a modal.
export function SearchNote({ model }: { model: BrowserViewModel }) {
    const t = useT();
    const engine = useAtomValue(model.searchNoteAtom);
    if (engine == null) {
        return null;
    }
    return (
        <div
            role="status"
            data-testid="browser-search-note"
            className="molten-browser-notice flex shrink-0 items-center gap-2 border-b border-border px-2 py-1 text-12 text-secondary"
        >
            <i className="fa fa-solid fa-magnifying-glass shrink-0 text-[var(--mt-state-info)]" />
            <span className="min-w-0 flex-1">
                {t("browser.searchNote.text", { engine })}
                {" · "}
                <MoltenButton
                    type="button"
                    variant="link"
                    tone="accent"
                    onClick={() => fireAndForget(() => openSettingsKey("browser", DefaultSearchSettingKey))}
                >
                    {t("browser.searchNote.change")}
                </MoltenButton>
            </span>
            <MoltenButton
                type="button"
                variant="ghost"
                aria-label={t("common.dismiss")}
                onClick={() => model.dismissSearchNote()}
                className="shrink-0 px-1 py-0"
            >
                <i className="fa fa-solid fa-xmark text-11" />
            </MoltenButton>
        </div>
    );
}
