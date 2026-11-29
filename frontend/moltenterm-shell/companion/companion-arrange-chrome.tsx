// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The controls the arranging mode lays over the dashboard (FR-SHELL-018, #2459, #2467, #2666): on each block the handle
// (the keyboard's button, laid over the block's tile, which is the pointer's handle too) and, in the block's bar, the eye,
// full width and the settings gear; on the usage attached to the main agent a tag that says what the row is, and a bar with
// Detach, the eye and the gear; in the main agent's own bar, in place of its tools, what the mode says and does: its name,
// Reset and Done. The blocks themselves are the dashboard's own, with their real content: these controls are all the mode
// adds, and none of them changes a block's size. Loaded with the arranging mode, out of the startup bundle.

import { useLayoutEffect, useRef } from "react";
import { useT } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { BlockBar, BlockBarButton } from "../suite/suite";
import type { ArrangeValue, BlockChrome } from "./companion-arrange-context";
import { handleTarget, moveRanked, positionOf, rankedIds, SectionNameKeys } from "./companion-arrange-model";
import type { ArrangeSession } from "./companion-arrange-session";
import { BlockTool } from "./companion-block";
import {
    BlockOption,
    BlockOptionKey,
    BlockPrefKey,
    optionAnnouncement,
    optionsOf,
    PrefDefaults,
    setLayoutOption,
} from "./companion-block-options";
import { BlockSettings } from "./companion-block-settings";
import { CompanionLayout, CompanionSectionId, isDefaultLayout, usageOf } from "./companion-layout";
import { useBlockPrefs } from "./companion-prefs";
import { CompactBlockPx } from "./companion-tasks";
import { hiddenRowsOf, setUsageRowHidden, windowChoices } from "./companion-usage-rows-model";

export type ArrangeChromeOptions = {
    arranging: boolean;
    session: ArrangeSession;
    flowRef: React.RefObject<HTMLDivElement>;
    // The block a pointer carries, and the handle of the attached usage that lifts it out.
    dragging: CompanionSectionId;
    onDetachDown: (e: React.PointerEvent<HTMLElement>) => void;
    // The flow's columns: the milestone block's width decides whether its groups open by themselves.
    columns: number;
    columnWidth: number;
    // The agent whose plan the usage shows, the key of the rows the layout hides.
    usageAgent: string;
};

export type ArrangeChrome = {
    // What the blocks read; null outside the mode.
    value: ArrangeValue;
    // The controls on the usage attached to the main agent; null when it is not.
    attached: React.ReactNode;
};

export function useArrangeChrome(o: ArrangeChromeOptions): ArrangeChrome {
    const t = useT();
    const { session, arranging } = o;
    const layout = session.layout;
    const { prefs, set: setPref } = useBlockPrefs();
    const focusAfter = useRef<{ id: CompanionSectionId; what: string }>(null);
    // After a move by the keyboard the handle that made it has the focus again, in its new place.
    useLayoutEffect(() => {
        const after = focusAfter.current;
        if (after == null) {
            return;
        }
        focusAfter.current = null;
        o.flowRef.current
            ?.querySelector<HTMLElement>(`[data-flow-id="${after.id}"] [data-arrange="${after.what}"]`)
            ?.focus();
    }, [layout]);
    if (!arranging) {
        return { value: null, attached: null };
    }
    const nameOf = (id: CompanionSectionId) => t(SectionNameKeys[id]);
    const optionOf = (id: CompanionSectionId, key: BlockOptionKey) => optionsOf(id).find((opt) => opt.key === key);
    // The Taken by others group opens by itself while the milestone block is wide (#2418): so it reads in its option.
    const tasksFull = layout.find((p) => p.id === "tasks")?.span === "full";
    const tasksWidth = o.columns >= 2 && tasksFull ? 0 : o.columnWidth;
    const defaults: PrefDefaults = { takenopen: !(tasksWidth > 0 && tasksWidth < CompactBlockPx) };
    const choices = windowChoices(session.windows, hiddenRowsOf(layout, o.usageAgent));
    // An option set, from the block's own buttons or its settings: a layout option is drafted with the layout, a
    // preference is saved as it is set; both are announced.
    const change = (id: CompanionSectionId, option: BlockOption, value: boolean) => {
        const name = nameOf(id);
        if (option.store === "layout") {
            session.setDraft(setLayoutOption(layout, id, option, value));
            session.announce(t(optionAnnouncement(option, value), { name }));
            return;
        }
        setPref(option.key as BlockPrefKey, value);
        session.announce(t(optionAnnouncement(option, value), { name, option: t(option.labelKey) }));
    };
    const move = (id: CompanionSectionId, to: number, what: string) => {
        const ranked = rankedIds(layout);
        const from = ranked.indexOf(id);
        const target = Math.max(0, Math.min(ranked.length - 1, to));
        if (target === from) {
            session.announce(
                t(from === 0 ? "companion.arrange.first" : "companion.arrange.last", { name: nameOf(id) })
            );
            return;
        }
        focusAfter.current = { id, what };
        session.setDraft(moveRanked(layout, id, target));
        session.announce(
            t("companion.arrange.moved", { name: nameOf(id), position: target + 1, total: ranked.length })
        );
    };
    const eye = (id: CompanionSectionId, shown: boolean) => (
        <BlockTool
            label={t("companion.arrange.show", { name: nameOf(id) })}
            pressed={shown}
            marker="show"
            onClick={() => {
                // The block and its ghost take each other's place: the eye that was pressed is the one that has the focus.
                focusAfter.current = { id, what: "show" };
                change(id, optionOf(id, "shown"), !shown);
            }}
            testId="companion-arrange-switch"
        >
            <i className={shown ? "fa fa-solid fa-eye" : "fa fa-solid fa-eye-slash"} aria-hidden="true" />
        </BlockTool>
    );
    const gear = (id: CompanionSectionId) => {
        const placement = layout.find((p) => p.id === id);
        return (
            <BlockSettings
                id={id}
                name={nameOf(id)}
                placement={placement}
                prefs={prefs}
                defaults={defaults}
                onChange={(option, value) => change(id, option, value)}
                rows={
                    id === "usage"
                        ? {
                              choices,
                              onSet: (key, hide) =>
                                  session.setDraft(
                                      setUsageRowHidden(
                                          layout,
                                          o.usageAgent,
                                          key,
                                          hide,
                                          session.windows.map((w) => w.id)
                                      )
                                  ),
                          }
                        : undefined
                }
            />
        );
    };
    const chromeOf = (id: string): BlockChrome => {
        const p = layout.find((placement) => placement.id === id);
        if (p == null) {
            return null;
        }
        const name = nameOf(p.id);
        const shown = p.hidden !== true;
        const attrs: Record<string, string> = { "data-section": p.id, "data-span": p.span };
        if (o.dragging === p.id) {
            attrs["data-dragging"] = "";
        }
        if (!shown) {
            attrs["data-hidden"] = "";
            return { handle: null, tools: eye(p.id, false), attrs };
        }
        const ranked = rankedIds(layout);
        const { position, total } = positionOf(layout, p.id);
        const full = p.span === "full";
        return {
            attrs,
            handle: (
                <button
                    type="button"
                    className="mt-cb-handle"
                    data-arrange="handle"
                    aria-label={t("companion.arrange.handleAt", { name, position, total })}
                    data-tip={t("companion.arrange.handleHelp")}
                    onKeyDown={(e) => {
                        const to = handleTarget(e.key, ranked.indexOf(p.id), ranked.length);
                        if (to == null) {
                            return;
                        }
                        e.preventDefault();
                        move(p.id, to, "handle");
                    }}
                    data-testid="companion-arrange-handle"
                />
            ),
            tools: (
                <>
                    {eye(p.id, true)}
                    <BlockTool
                        label={t("companion.arrange.wide", { name })}
                        pressed={full}
                        marker="wide"
                        onClick={() => change(p.id, optionOf(p.id, "wide"), !full)}
                        testId="companion-arrange-wide"
                    >
                        <i className="fa fa-solid fa-arrows-left-right" aria-hidden="true" />
                    </BlockTool>
                    {gear(p.id)}
                </>
            ),
        };
    };
    // The usage attached to the main agent is in its block, not in the flow: it has no rank, so it has no handle to move
    // it and no full width. A tag on the left of its row's line says what the row is; its bar, on the right, holds Detach
    // (a click, or a drag that lifts it out), the eye and the gear.
    const attached = usageOf(layout).attached ? (
        <div
            className="mt-cdash-attached-chrome"
            role="group"
            aria-label={t("companion.arrange.attachedControls")}
            data-testid="companion-attached-controls"
        >
            <span className="mt-cdash-tag" data-tip={t("companion.arrange.attachedTagHelp")}>
                <i className="fa fa-solid fa-paperclip" aria-hidden="true" />
                {t("companion.arrange.attachedTag")}
            </span>
            <BlockBar>
                <BlockTool
                    label={t("companion.arrange.detach", { name: nameOf("usage") })}
                    tip={t("companion.arrange.detachHelp")}
                    marker="detach"
                    onPointerDown={o.onDetachDown}
                    onClick={() => change("usage", optionOf("usage", "attached"), false)}
                    testId="companion-arrange-detach"
                >
                    <i className="fa-solid fa-link-slash" aria-hidden="true" />
                    <span>{t("companion.arrange.detachShort")}</span>
                </BlockTool>
                {eye("usage", true)}
                {gear("usage")}
            </BlockBar>
        </div>
    ) : null;
    return { value: { chromeOf }, attached };
}

// What the mode says and does, in the main agent's own bar in place of its tools while the dashboard is arranged (#2666):
// its name, with its sentence in the tip and the focus the mode takes when it opens, Reset (only when the layout is not
// the default) and Done, the molten action. Nothing is laid over the dashboard: the bar is the block's own line.
export function ArrangeModeBar({
    layout,
    onReset,
    onDone,
    titleRef,
}: {
    layout: CompanionLayout;
    onReset: () => void;
    onDone: () => void;
    titleRef: React.RefObject<HTMLSpanElement>;
}) {
    const t = useT();
    const isDefault = isDefaultLayout(layout);
    return (
        <span
            role="group"
            aria-label={t("companion.arrange.title")}
            className="contents"
            data-testid="companion-arrange"
        >
            <span ref={titleRef} tabIndex={-1} className="mt-arr-mode" data-tip={t("companion.arrange.hint")}>
                <i className="fa fa-solid fa-table-columns" aria-hidden="true" />
                <span className="mt-arr-mode-text">{t("companion.arrange.mode")}</span>
            </span>
            <BlockBarButton
                className="mt-arr-reset"
                aria-label={t("companion.arrange.reset")}
                aria-disabled={isDefault}
                data-tip={t("companion.arrange.reset")}
                onClick={() => {
                    if (!isDefault) {
                        onReset();
                    }
                }}
                data-testid="companion-arrange-reset"
            >
                <i className="fa fa-solid fa-rotate-left" aria-hidden="true" />
                <span>{t("companion.arrange.resetShort")}</span>
            </BlockBarButton>
            <MoltenButton
                type="button"
                variant="primary"
                size="sm"
                className="mt-arr-done"
                data-tip={t("companion.arrange.doneHelp")}
                onClick={onDone}
                data-testid="companion-arrange-done"
            >
                {t("companion.arrange.done")}
            </MoltenButton>
        </span>
    );
}

// What assistive technology hears after each change of the mode.
export function ArrangeNote({ note }: { note: string }) {
    return (
        <div
            role="status"
            aria-live="polite"
            aria-atomic="true"
            className="sr-only"
            data-testid="companion-arrange-note"
        >
            {note}
        </div>
    );
}
