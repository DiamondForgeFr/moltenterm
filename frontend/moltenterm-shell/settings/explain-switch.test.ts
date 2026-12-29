// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from "fs";
import { join } from "path";
import { describe, expect, it } from "vitest";
import {
    ExplainOffMetaKey,
    ExplainSettingKey,
    explainEffectiveOn,
    setExplanations,
    withEffectiveExplain,
    type ExplainWrites,
} from "./explain-switch";

const ScreenSource = readFileSync(join(__dirname, "settings-screen.tsx"), "utf8");
const Mark = 1767225600000;

type Call = ["mark", number | null] | ["setting", boolean | null];

// Writes that go through and say in which order, or that fail where told.
function fakeWrites(fails: { mark?: boolean; setting?: boolean } = {}): { writes: ExplainWrites; calls: Call[] } {
    const calls: Call[] = [];
    return {
        calls,
        writes: {
            writeMark: async (mark) => {
                calls.push(["mark", mark]);
                if (fails.mark) {
                    throw new Error("mark not saved");
                }
            },
            writeSetting: async (value) => {
                calls.push(["setting", value]);
                if (fails.setting) {
                    throw new Error("setting not saved");
                }
            },
        },
    };
}

describe("the explanations' switch shows what wavesrv does (#3140, review finding 1)", () => {
    it("is on unless the setting says false or the mark of the developer's off is there", () => {
        expect(explainEffectiveOn(undefined, {})).toBe(true);
        expect(explainEffectiveOn(null, undefined)).toBe(true);
        expect(explainEffectiveOn(true, {})).toBe(true);
        expect(explainEffectiveOn(false, {})).toBe(false);
        expect(explainEffectiveOn(true, { [ExplainOffMetaKey]: Mark })).toBe(false);
        expect(explainEffectiveOn(undefined, { [ExplainOffMetaKey]: Mark })).toBe(false);
        expect(explainEffectiveOn(false, { [ExplainOffMetaKey]: Mark })).toBe(false);
        expect(explainEffectiveOn(undefined, { [ExplainOffMetaKey]: null })).toBe(true);
        expect(explainEffectiveOn(undefined, { "molten:ticketsummaries": Mark })).toBe(true);
    });

    it("shows off a setting a program turned back on over the mark, and leaves the other rows as they are", () => {
        const saved = { [ExplainSettingKey]: true, "term:fontsize": 13 };
        expect(withEffectiveExplain(saved, { [ExplainOffMetaKey]: Mark })).toEqual({
            [ExplainSettingKey]: false,
            "term:fontsize": 13,
        });
        expect(withEffectiveExplain({ "term:fontsize": 13 }, { [ExplainOffMetaKey]: Mark })).toEqual({
            [ExplainSettingKey]: false,
            "term:fontsize": 13,
        });
        expect(withEffectiveExplain(saved, {})).toBe(saved);
        expect(withEffectiveExplain(saved, undefined)).toBe(saved);
        const off = { [ExplainSettingKey]: false };
        expect(withEffectiveExplain(off, { [ExplainOffMetaKey]: Mark })).toBe(off);
        expect(saved[ExplainSettingKey]).toBe(true);
    });

    it("never shows on a state wavesrv reads as off", () => {
        for (const setting of [undefined, null, true, false]) {
            for (const meta of [undefined, {}, { [ExplainOffMetaKey]: Mark }, { [ExplainOffMetaKey]: null }]) {
                const shown = withEffectiveExplain(setting == null ? {} : { [ExplainSettingKey]: setting }, meta);
                const showsOn = shown[ExplainSettingKey] !== false;
                expect(showsOn, `${setting} ${JSON.stringify(meta)}`).toBe(explainEffectiveOn(setting, meta));
            }
        }
    });
});

describe("turning the explanations off and on keeps off winning (#3140, review finding 1)", () => {
    it("off writes the mark first, then the setting", async () => {
        const { writes, calls } = fakeWrites();
        await setExplanations(false, writes, Mark);
        expect(calls).toEqual([
            ["mark", Mark],
            ["setting", false],
        ]);
    });

    it("on writes the setting first and clears the mark last", async () => {
        const { writes, calls } = fakeWrites();
        await setExplanations(true, writes, Mark);
        expect(calls).toEqual([
            ["setting", true],
            ["mark", null],
        ]);
    });

    it("the reset to the default is turning on, with the key removed", async () => {
        const { writes, calls } = fakeWrites();
        await setExplanations(null, writes, Mark);
        expect(calls).toEqual([
            ["setting", null],
            ["mark", null],
        ]);
    });

    it("off still writes the setting when the mark could not be written, and says it failed", async () => {
        const { writes, calls } = fakeWrites({ mark: true });
        await expect(setExplanations(false, writes, Mark)).rejects.toThrow("mark not saved");
        expect(calls).toEqual([
            ["mark", Mark],
            ["setting", false],
        ]);
    });

    it("off keeps the mark when the setting could not be written, and says it failed", async () => {
        const { writes, calls } = fakeWrites({ setting: true });
        await expect(setExplanations(false, writes, Mark)).rejects.toThrow("setting not saved");
        expect(calls).toEqual([
            ["mark", Mark],
            ["setting", false],
        ]);
    });

    it("on leaves the mark, so it stays off, when the setting could not be written", async () => {
        const { writes, calls } = fakeWrites({ setting: true });
        await expect(setExplanations(true, writes, Mark)).rejects.toThrow("setting not saved");
        expect(calls).toEqual([["setting", true]]);
    });

    it("on says it failed when the mark could not be cleared", async () => {
        const { writes, calls } = fakeWrites({ mark: true });
        await expect(setExplanations(true, writes, Mark)).rejects.toThrow("mark not saved");
        expect(calls).toEqual([
            ["setting", true],
            ["mark", null],
        ]);
    });
});

describe("the settings screen goes through the switch's own writes", () => {
    it("writes the explanations' setting by setExplanations, and nothing else writes it", () => {
        expect(ScreenSource).toMatch(/entry\.key === ExplainSettingKey\) \{\s*await writeExplanations\(value\);/);
        expect(ScreenSource).toMatch(/await setExplanations\(/);
        expect(ScreenSource).toMatch(/\[ExplainOffMetaKey\]: mark/);
    });

    it("shows what the rows read through the effective state", () => {
        expect(ScreenSource).toMatch(/withEffectiveExplain\(savedSettings, clientMeta\)/);
    });
});
