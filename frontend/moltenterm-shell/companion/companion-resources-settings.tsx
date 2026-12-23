// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The gear of the companion's Resources block (FR-SHELL-161, #2773): a compact popover, of the block settings' look, with the
// four numbers of the budget the developer can set by hand when the formula is too strict or too loose (the cores and the
// memory kept for their own apps, the heavy-work slots and the agents at once). The same rows as Settings (Agents,
// Resources), written to the same keys. A field commits on Enter or when it loses focus, and an empty one is automatic, said
// in words with what it gives now ("auto: 2 slots"). The reading wavesrv gives is the only source: the block asks again
// once a number was written, so the words follow.

import { Settings } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ResourcesView } from "../agent-state-model";
import { writeSettings } from "../command-panel/bindings";
import { useLocale, useT } from "../i18n/i18n";
import { MenuPopover } from "../menu/menu-popover";
import {
    autoWords,
    decideCommit,
    fieldText,
    FreeIdleKey,
    ResourceSettingIds,
    ResourceSettingKeys,
    settingOf,
    type ResourceSettingId,
} from "../settings/resources-settings-model";
import { SwitchTrack } from "../suite/controls";
import { TextField } from "../suite/fields";
import { BlockTool } from "./companion-block";
import { resourcesWords } from "./companion-resources-model";

// A number written, or cleared (null): the keys of Settings, which wavesrv reads at its next look.
export async function writeResourceSetting(id: ResourceSettingId, value: number): Promise<void> {
    await writeSettings({ [ResourceSettingKeys[id]]: value ?? null });
}

export type ResourceSettingWriter = (id: ResourceSettingId, value: number) => Promise<void>;

// The switch written: off is written as false, and on clears the key, since on is what automatic gives (#3063).
export async function writeFreeIdleSetting(on: boolean): Promise<void> {
    await writeSettings({ [FreeIdleKey]: on ? null : false });
}

export type FreeIdleWriter = (on: boolean) => Promise<void>;

// "Free an idle slot by itself" (FR-MC-058): a switch, with what it does under its label. The mark and the buttons of an idle
// slot stay whatever it says: it only decides whether MoltenTerm frees the slot without being asked.
function FreeIdleRow({ view, write }: { view: ResourcesView; write: FreeIdleWriter }) {
    const t = useT();
    const helpId = useId();
    const saved = view?.settings?.freeidle?.value;
    const [failed, setFailed] = useState(false);
    if (saved == null) {
        return null;
    }
    const toggle = async () => {
        setFailed(false);
        try {
            await write(!saved);
        } catch (e) {
            console.log("companion: resources setting", FreeIdleKey, e);
            setFailed(true);
        }
    };
    return (
        <button
            type="button"
            role="switch"
            aria-checked={saved}
            aria-describedby={helpId}
            className="mt-cb-setting mt-cres-setting mt-cres-switch"
            data-testid="companion-resources-setting-freeidle"
            onClick={() => void toggle()}
        >
            <span className="mt-cb-setting-label mt-cres-setting-label">
                {t(`settings.items.${FreeIdleKey}.label`)}
                <span id={helpId} className="mt-cres-setting-auto">
                    {t(`settings.items.${FreeIdleKey}.description`)}
                </span>
                {failed ? (
                    <span role="alert" className="mt-cres-setting-error">
                        {t("companion.resources.settings.error")}
                    </span>
                ) : null}
            </span>
            <SwitchTrack on={saved} />
        </button>
    );
}

function SettingRow({ id, view, write }: { id: ResourceSettingId; view: ResourcesView; write: ResourceSettingWriter }) {
    const t = useT();
    const locale = useLocale();
    const inputId = useId();
    const saved = fieldText(id, settingOf(view, id));
    const [draft, setDraft] = useState(saved);
    const [failed, setFailed] = useState(false);
    useEffect(() => setDraft(saved), [saved]);
    const auto = view != null ? autoWords(resourcesWords(locale), view, id) : null;
    const commit = async () => {
        const commitment = decideCommit(id, draft, saved);
        if (!commitment.write) {
            setDraft(saved);
            return;
        }
        setFailed(false);
        try {
            await write(id, commitment.value);
        } catch (e) {
            console.log("companion: resources setting", id, e);
            setDraft(saved);
            setFailed(true);
        }
    };
    return (
        <div className="mt-cb-setting mt-cres-setting" data-testid={`companion-resources-setting-${id}`}>
            <label className="mt-cb-setting-label mt-cres-setting-label" htmlFor={inputId}>
                {t(`settings.items.${ResourceSettingKeys[id]}.label`)}
                {auto != null ? (
                    <span className="mt-cres-setting-auto" data-testid={`companion-resources-setting-auto-${id}`}>
                        {auto}
                    </span>
                ) : null}
                {failed ? (
                    <span role="alert" className="mt-cres-setting-error">
                        {t("companion.resources.settings.error")}
                    </span>
                ) : null}
            </label>
            <TextField
                id={inputId}
                className="mt-cres-setting-field"
                inputMode="numeric"
                spellCheck={false}
                autoComplete="off"
                value={draft}
                placeholder={t("settings.auto")}
                data-testid={`companion-resources-setting-field-${id}`}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={() => void commit()}
                onKeyDown={(e) => {
                    if (e.key === "Enter") {
                        e.preventDefault();
                        void commit();
                    } else if (e.key === "Escape" && draft !== saved) {
                        // A number being typed goes back; the popover closes on the next Escape.
                        e.preventDefault();
                        e.stopPropagation();
                        setDraft(saved);
                    }
                }}
            />
        </div>
    );
}

// The focus goes to the first field when the popover opens, not to the card: a card that holds the focus draws the keyboard
// ring round itself, in the action colour, which marks actions only. A focus already inside the body (a number being typed)
// stays where it is. False when there is no field to take it.
export function focusFirstField(body: HTMLElement): boolean {
    const field = body?.querySelector<HTMLInputElement>("input");
    if (field == null || body.contains(body.ownerDocument.activeElement)) {
        return false;
    }
    field.focus();
    return true;
}

// The popover's content for a reading: the four numbers, each with its field and what automatic gives.
export function ResourcesSettingsBody({
    view,
    write,
    writeFreeIdle = writeFreeIdleSetting,
    bodyRef,
}: {
    view: ResourcesView;
    write: ResourceSettingWriter;
    writeFreeIdle?: FreeIdleWriter;
    bodyRef?: React.RefObject<HTMLDivElement>;
}) {
    const t = useT();
    return (
        <div ref={bodyRef} className="mt-cb-settings-body" data-testid="companion-resources-settings">
            <h3 className="mt-cb-settings-title">{t("companion.resources.settings.title")}</h3>
            <p className="mt-cb-rows-note mt-cres-settings-hint">{t("companion.resources.settings.hint")}</p>
            {ResourceSettingIds.map((id) => (
                <SettingRow key={id} id={id} view={view} write={write} />
            ))}
            <FreeIdleRow view={view} write={writeFreeIdle} />
        </div>
    );
}

// The gear on the block's bar, and the popover it opens. onChanged is told once a number was written, so that the block
// reads the budget again.
export function ResourcesSettingsTool({
    view,
    onChanged,
    write = writeResourceSetting,
    writeFreeIdle = writeFreeIdleSetting,
    defaultOpen = false,
}: {
    view: ResourcesView;
    onChanged: () => void;
    write?: ResourceSettingWriter;
    writeFreeIdle?: FreeIdleWriter;
    // The popover starts open (the preview and its screenshots): once the gear is drawn, which it is anchored to.
    defaultOpen?: boolean;
}) {
    const t = useT();
    const [open, setOpen] = useState(false);
    const button = useRef<HTMLButtonElement>(null);
    const body = useRef<HTMLDivElement>(null);
    const onPlaced = useCallback((placed: boolean) => {
        if (placed) {
            focusFirstField(body.current);
        }
    }, []);
    useEffect(() => {
        if (defaultOpen) {
            setOpen(true);
        }
    }, [defaultOpen]);
    const writeAndRead: ResourceSettingWriter = async (id, value) => {
        await write(id, value);
        onChanged();
    };
    const writeSwitchAndRead: FreeIdleWriter = async (on) => {
        await writeFreeIdle(on);
        onChanged();
    };
    return (
        <>
            <BlockTool
                label={t("companion.resources.settings.tool")}
                buttonRef={button}
                opens={{ open }}
                marker="resources-settings"
                onClick={() => setOpen(!open)}
                testId="companion-resources-settings-tool"
            >
                <Settings strokeWidth={2} aria-hidden />
            </BlockTool>
            {open && button.current != null ? (
                <MenuPopover
                    anchor={button.current}
                    onClose={() => setOpen(false)}
                    placement="bottom-end"
                    role="dialog"
                    ariaLabel={t("companion.resources.settings.tool")}
                    className="mt-cb-settings mt-cres-settings"
                    focusManaged
                    initialFocus={-1}
                    onPlaced={onPlaced}
                >
                    <ResourcesSettingsBody
                        view={view}
                        write={writeAndRead}
                        writeFreeIdle={writeSwitchAndRead}
                        bodyRef={body}
                    />
                </MenuPopover>
            ) : null}
        </>
    );
}
