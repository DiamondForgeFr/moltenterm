// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The update notification says what the release brings in the interface language of the moment it is published
// (#2834), and in English where the release has no translation.

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { I18nModel } from "../i18n/i18n";
import { MoltentermNotifications } from "../notifications-store";
import { ReleaseOffer } from "./release-feed";
import { ReleaseUpdateModel } from "./release-update-store";

const Offer: ReleaseOffer = {
    tag: "v1.0.1",
    version: "1.0.1",
    url: "https://github.com/DiamondForgeFr/moltenterm/releases/tag/v1.0.1",
    notes: "## What this version brings\n\nMoltenTerm starts faster.\n\n- Opening a tab takes less.",
    localized: {
        fr: "## Ce qu'apporte cette version\n\nMoltenTerm démarre plus vite.\n\n- Ouvrir un onglet prend moins.",
    },
    publishedat: "2026-12-05T10:00:00Z",
};

const published: { title?: string; message?: string }[] = [];

beforeAll(() => {
    vi.spyOn(MoltentermNotifications.getInstance(), "publish").mockImplementation((input: any) => {
        published.push(input);
    });
});

async function announced(language: string, offer: ReleaseOffer): Promise<{ title?: string; message?: string }> {
    I18nModel.getInstance().setLanguageSetting(language);
    await I18nModel.getInstance().whenReady();
    published.length = 0;
    ReleaseUpdateModel.getInstance().announce(offer);
    expect(published).toHaveLength(1);
    return published[0];
}

afterEach(async () => {
    I18nModel.getInstance().setLanguageSetting("en");
    await I18nModel.getInstance().whenReady();
});

describe("the update notification", () => {
    it("says the notes in English to an English interface", async () => {
        const { message } = await announced("en", Offer);
        expect(message).toBe("What this version brings: MoltenTerm starts faster; Opening a tab takes less.");
    });

    it("says the notes in French to a French interface", async () => {
        const { message } = await announced("fr", Offer);
        expect(message).toBe(
            "Ce qu'apporte cette version: MoltenTerm démarre plus vite; Ouvrir un onglet prend moins."
        );
    });

    it("says them in English to a French interface when the release has no French notes", async () => {
        const { message } = await announced("fr", { ...Offer, localized: undefined });
        expect(message).toBe("What this version brings: MoltenTerm starts faster; Opening a tab takes less.");
    });

    it("keeps its title in the interface language, as before", async () => {
        expect((await announced("en", Offer)).title).toBe("MoltenTerm 1.0.1 is available");
        expect((await announced("fr", Offer)).title).toContain("1.0.1");
    });
});
