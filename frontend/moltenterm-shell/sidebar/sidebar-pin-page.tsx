// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The pin page of the sidebar (FR-SHELL-080): the view's name, and the two scopes in plain words.

import { atoms, globalStore } from "@/app/store/global";
import { makeORef, useWaveObjectValue } from "@/app/store/wos";
import { cn, fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { useEffect, useRef } from "react";
import { useT } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { TextField } from "../suite/fields";
import { viewDisplayName } from "../tab-identity-ui";
import { colourStops } from "../workspace-colour";
import { workspaceShownName } from "../workspace-default-name";
import { SidebarGlyph } from "./sidebar-icons";
import type { SidebarWorkspaces } from "./sidebar-workspaces";
import { ViewGlyph, viewGlyphAtom } from "./view-glyph";
import { PinScope } from "./view-pins-model";
import { PinDraft, ViewPins } from "./view-pins-store";

// The pin page (FR-SHELL-080): the view's name, and the two scopes in plain words. It takes the place of the
// workspace's lists until the view is pinned or the page cancelled.
export function PinPage({ draft, workspaces }: { draft: PinDraft; workspaces: SidebarWorkspaces }) {
    const t = useT();
    const pins = ViewPins.getInstance();
    const ws = useAtomValue(atoms.workspace);
    const [tab] = useWaveObjectValue<Tab>(makeORef("tab", draft.tabId));
    const glyph = useAtomValue(viewGlyphAtom(draft.tabId));
    const inputRef = useRef<HTMLInputElement>(null);
    useEffect(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
    }, [draft.tabId]);
    const workspace = workspaceShownName(ws?.name, t) || t("rail.unsavedWorkspace");
    const panels = tab?.blockids?.length ?? 0;
    const setDraft = (next: Partial<PinDraft>) =>
        globalStore.set(pins.draftAtom, { ...globalStore.get(pins.draftAtom), ...next });
    const cancel = () => pins.closePinPage();
    const submit = () => fireAndForget(() => pins.finishPinPage());
    const scope = (value: PinScope, titleKey: string, bodyKey: string, extra?: React.ReactNode) => (
        <button
            type="button"
            role="radio"
            aria-checked={draft.scope === value}
            className={cn(
                "mt-sb-scope flex w-full cursor-pointer items-start gap-2.5 rounded-6 border p-2.5 text-left text-secondary transition-colors duration-120 ease-mt",
                draft.scope === value
                    ? "border-accent bg-[color-mix(in_srgb,var(--mt-accent)_12%,color-mix(in_srgb,var(--mt-sink)_18%,transparent))] text-primary"
                    : "border-veil/[0.12] bg-sink/[0.18] hover:border-veil/25"
            )}
            data-testid={`sidebar-pin-scope-${value}`}
            onClick={() => setDraft({ scope: value })}
        >
            <span className="mt-sb-radio mt-0.5 h-3.5 w-3.5 shrink-0 rounded-full" aria-hidden />
            <span className="text-12 leading-[1.5]">
                <b className="mb-[3px] block text-primary">{t(titleKey, { workspace })}</b>
                {t(bodyKey, { workspace, count: panels })}
                {extra}
            </span>
        </button>
    );
    return (
        <form
            className="flex shrink-0 flex-col gap-3 px-0.5 py-1"
            data-testid="sidebar-pin-page"
            onSubmit={(e) => {
                e.preventDefault();
                submit();
            }}
            onKeyDown={(e) => {
                if (e.key === "Escape") {
                    e.preventDefault();
                    cancel();
                }
            }}
        >
            <div className="flex items-center gap-1.5 border-t border-veil/10 pt-1.5">
                <b className="text-13 text-primary">{t("sidebar.pins.page.title")}</b>
                <MoltenButton
                    type="button"
                    variant="icon"
                    className="ml-auto"
                    aria-label={t("sidebar.pins.page.cancel")}
                    data-tip={t("sidebar.pins.page.cancel")}
                    onClick={cancel}
                >
                    <SidebarGlyph name="x" size={14} />
                </MoltenButton>
            </div>
            <div className="flex h-[52px] w-24 flex-col items-center justify-center gap-[5px] self-center rounded-6 bg-veil/20 px-1 text-11 text-primary shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--mt-veil)_20%,transparent)]">
                <ViewGlyph icons={glyph} />
                <span className="max-w-full truncate">{draft.name || viewDisplayName(tab)}</span>
            </div>
            <label className="flex flex-col gap-[5px] text-12 text-muted">
                {t("sidebar.pins.page.name")}
                <TextField
                    ref={inputRef}
                    fill="sunk"
                    value={draft.name}
                    data-testid="sidebar-pin-name"
                    onChange={(e) => setDraft({ name: e.target.value })}
                />
            </label>
            <div role="radiogroup" aria-label={t("sidebar.pins.page.scope")} className="flex flex-col gap-2">
                {scope("here", "sidebar.pins.page.hereTitle", "sidebar.pins.page.hereBody")}
                {scope(
                    "everywhere",
                    "sidebar.pins.page.everywhereTitle",
                    "sidebar.pins.page.everywhereBody",
                    <span className="mt-sb-mini mt-[7px] flex gap-1" aria-hidden>
                        {workspaces.all.map((entry) => (
                            <i
                                key={entry.id}
                                className={cn(
                                    "relative inline-block h-4 w-4 rounded-4 opacity-90",
                                    !entry.active && "is-other"
                                )}
                                style={{ background: colourStops(entry.color)[0] ?? "var(--color-secondary)" }}
                            />
                        ))}
                    </span>
                )}
            </div>
            <div className="mt-1 flex flex-col gap-1.5">
                <MoltenButton type="submit" variant="primary" className="rounded-4" data-testid="sidebar-pin-submit">
                    {t("sidebar.pins.page.pin")}
                </MoltenButton>
                <MoltenButton type="button" className="rounded-4" onClick={cancel}>
                    {t("sidebar.pins.page.cancel")}
                </MoltenButton>
            </div>
        </form>
    );
}
