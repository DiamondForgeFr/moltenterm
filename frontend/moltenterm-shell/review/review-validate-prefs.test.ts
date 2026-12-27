// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi } from "vitest";

const Mocks = vi.hoisted(() => ({ setConfig: vi.fn(async () => {}) }));

vi.mock("@/app/store/wshclientapi", () => ({ RpcApi: { SetConfigCommand: Mocks.setConfig } }));
vi.mock("@/app/store/wshrpcutil", () => ({ TabRpcClient: {} }));
vi.mock("@/app/store/global", () => ({ getSettingsKeyAtom: () => null }));

import { ValidateTechKey, writeValidateTech } from "./review-validate-prefs";

describe("the technical summary's fold (FR-REV-038 AC2)", () => {
    it("is a MoltenTerm setting, kept for the next pull requests", async () => {
        expect(ValidateTechKey).toBe("moltenterm:validatetech");
        Mocks.setConfig.mockClear();
        await writeValidateTech(true);
        expect(Mocks.setConfig).toHaveBeenCalledWith({}, { "moltenterm:validatetech": true });
        await writeValidateTech(false);
        expect(Mocks.setConfig).toHaveBeenLastCalledWith({}, { "moltenterm:validatetech": false });
    });
});
