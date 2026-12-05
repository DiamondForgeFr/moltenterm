// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Settings › General › New views (FR-SHELL-089, DS-SHELL-128): the choices of "When a new view opens", and the editor
// of the chooser's favourites (2 to 4, in order) under it.

import { atoms, getSettingsKeyAtom } from "@/app/store/global";
import { RpcApi } from "@/app/store/wshclientapi";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { isMacOS } from "@/util/platformutil";
import { fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { useMemo } from "react";
import { useLocale, useT } from "../i18n/i18n";
import type { PaletteEntry } from "../palette/palette-model";
import { formatKeys } from "../shortcuts/format";
import { newViewFavoriteBindings } from "../shortcuts/registry";
import { MoltenButton } from "../suite/button";
import { SelectField } from "../suite/fields";
import { readWorkspaceProject } from "../workspace-project";
import {
    addFavorite,
    favoriteIds,
    MaxFavorites,
    MinFavorites,
    moveFavorite,
    newViewChoices,
    NewViewFavoritesKey,
    removeFavorite,
    replaceFavorite,
} from "./new-view-model";

// The value the settings screen's select reads for app:newviewopen's options.
export const NewViewChoicesOptions = "newviewchoices";

export function useNewViewChoices(): PaletteEntry[] {
    const fullConfig = useAtomValue(atoms.fullConfigAtom);
    const ws = useAtomValue(atoms.workspace);
    const locale = useLocale();
    const projectLinked = readWorkspaceProject(ws).dir !== "";
    return useMemo(
        () =>
            newViewChoices({
                presets: fullConfig?.presets,
                widgets: fullConfig?.widgets,
                workspaceId: ws?.oid,
                projectLinked,
            }),
        [fullConfig, ws?.oid, projectLinked, locale]
    );
}

function writeFavorites(ids: string[]) {
    fireAndForget(() => RpcApi.SetConfigCommand(TabRpcClient, { [NewViewFavoritesKey]: ids } as SettingsType));
}

export function NewViewFavorites() {
    const t = useT();
    const choices = useNewViewChoices();
    const setting = useAtomValue(getSettingsKeyAtom(NewViewFavoritesKey));
    const ids = favoriteIds(setting);
    const mac = isMacOS();
    const keys = newViewFavoriteBindings(mac).map((k) => formatKeys(k, mac));
    const unused = choices.filter((c) => !ids.includes(c.id));
    return (
        <div className="molten-settings-row flex flex-col gap-1.5 px-5 py-3" data-testid="settings-new-view-favorites">
            <div className="text-12 font-medium text-primary">{t("newView.settings.title")}</div>
            <div className="text-12 text-muted">{t("newView.settings.hint")}</div>
            <ul className="flex flex-col gap-1">
                {ids.map((id, i) => {
                    const known = choices.some((c) => c.id === id);
                    return (
                        <li key={id} className="flex min-w-0 items-center gap-2 text-12" data-favorite={id}>
                            <span className="w-4 shrink-0 text-right text-muted">{i + 1}</span>
                            <SelectField
                                aria-label={t("newView.settings.change", { n: i + 1 })}
                                value={id}
                                onChange={(e) => writeFavorites(replaceFavorite(ids, i, e.target.value))}
                                className="flex-1"
                            >
                                {known ? null : <option value={id}>{t("newView.settings.unknown", { id })}</option>}
                                {choices
                                    .filter((c) => c.id === id || !ids.includes(c.id))
                                    .map((c) => (
                                        <option key={c.id} value={c.id}>
                                            {c.label}
                                        </option>
                                    ))}
                            </SelectField>
                            <span className="w-12 shrink-0 font-mono text-11 text-muted">{keys[i] ?? ""}</span>
                            <MoltenButton
                                type="button"
                                variant="icon"
                                className="h-row w-row rounded-4 text-12"
                                data-tip={t("newView.settings.moveUp")}
                                aria-label={t("newView.settings.moveUp")}
                                disabled={i === 0}
                                onClick={() => writeFavorites(moveFavorite(ids, i, -1))}
                            >
                                <i className="fa-solid fa-arrow-up" />
                            </MoltenButton>
                            <MoltenButton
                                type="button"
                                variant="icon"
                                className="h-row w-row rounded-4 text-12"
                                data-tip={t("newView.settings.moveDown")}
                                aria-label={t("newView.settings.moveDown")}
                                disabled={i === ids.length - 1}
                                onClick={() => writeFavorites(moveFavorite(ids, i, 1))}
                            >
                                <i className="fa-solid fa-arrow-down" />
                            </MoltenButton>
                            <MoltenButton
                                type="button"
                                variant="icon"
                                className="h-row w-row rounded-4 text-12"
                                data-tip={t("newView.settings.remove")}
                                aria-label={t("newView.settings.remove")}
                                disabled={ids.length <= MinFavorites}
                                onClick={() => writeFavorites(removeFavorite(ids, i))}
                            >
                                <i className="fa-solid fa-xmark" />
                            </MoltenButton>
                        </li>
                    );
                })}
            </ul>
            {ids.length < MaxFavorites && unused.length > 0 ? (
                <div>
                    <MoltenButton
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="inline-flex h-row shrink-0 items-center gap-1.5 text-12"
                        data-testid="settings-new-view-add"
                        onClick={() => writeFavorites(addFavorite(ids, unused[0].id))}
                    >
                        <i className="fa-solid fa-plus" />
                        {t("newView.settings.add")}
                    </MoltenButton>
                </div>
            ) : null}
        </div>
    );
}
