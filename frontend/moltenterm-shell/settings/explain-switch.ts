// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The switch of the explanations of pull requests (review:explainpr, #3140, FR-REV-039). They are on unless the developer
// turns them off. The setting is a line of settings.json, which a program can edit by hand (delete it, write true), so his
// off is also kept as a mark in the client's meta, under a molten:* key that no terminal can write. wavesrv writes by
// itself only while the setting is not false and the mark is absent (pkg/molten/prexplain consent.go).

// Must match pkg/molten/prexplain ExplainSettingKey and ExplainOffKey.
export const ExplainSettingKey = "review:explainpr";
export const ExplainOffMetaKey = "molten:explainoff";

export type ExplainWrites = {
    // The mark in the client's meta: a moment when the switch is turned off, null to clear it.
    writeMark: (mark: number | null) => Promise<void>;
    // The setting: false when turned off, true or null (the default, on) when turned on.
    writeSetting: (value: boolean | null) => Promise<void>;
};

// The explanations are on as wavesrv reads them: the setting is not false and the mark is absent. A mark with the setting
// on or unset is off: the switch shows off, and one click turns it on.
export function explainEffectiveOn(setting: unknown, clientMeta: Record<string, unknown>): boolean {
    return setting !== false && clientMeta?.[ExplainOffMetaKey] == null;
}

// The settings the rows show: the explanations' own is what the switch is, not what the file says.
export function withEffectiveExplain(
    settings: Record<string, unknown>,
    clientMeta: Record<string, unknown>
): Record<string, unknown> {
    if (settings?.[ExplainSettingKey] === false || clientMeta?.[ExplainOffMetaKey] == null) {
        return settings;
    }
    return { ...settings, [ExplainSettingKey]: false };
}

// Off wins at every moment between the two writes and when one of them fails: turning off writes the mark first, and the
// setting even when the mark did not go through; turning on writes the setting first and clears the mark last, so a failed
// write leaves it off. The first error is raised once both were tried.
export async function setExplanations(next: unknown, writes: ExplainWrites, now: number): Promise<void> {
    if (next === false) {
        const failures: unknown[] = [];
        try {
            await writes.writeMark(now);
        } catch (e) {
            failures.push(e);
        }
        try {
            await writes.writeSetting(false);
        } catch (e) {
            failures.push(e);
        }
        if (failures.length > 0) {
            throw failures[0];
        }
        return;
    }
    await writes.writeSetting(next === true ? true : null);
    await writes.writeMark(null);
}
