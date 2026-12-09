// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Settings › About says what the offered release brings in the interface language (#2834), and in English where the
// release has no translation.

import { globalStore } from "@/app/store/jotaiStore";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { I18nModel } from "../i18n/i18n";
import { ReleaseOffer } from "./release-feed";
import { ReleaseUpdateCard } from "./release-update-card";
import { ReleaseUpdateModel } from "./release-update-store";

const Offer: ReleaseOffer = {
    tag: "v1.0.1",
    version: "1.0.1",
    url: "https://github.com/DiamondForgeFr/moltenterm/releases/tag/v1.0.1",
    notes: "## What this version brings\n\n- Opening a tab takes less.",
    localized: { fr: "## Ce qu'apporte cette version\n\n- Ouvrir un onglet prend moins." },
    publishedat: "2026-12-05T10:00:00Z",
};

async function shown(language: string, offer: ReleaseOffer): Promise<string> {
    I18nModel.getInstance().setLanguageSetting(language);
    await I18nModel.getInstance().whenReady();
    globalStore.set(ReleaseUpdateModel.getInstance().offerAtom, offer);
    return renderToStaticMarkup(<ReleaseUpdateCard />);
}

afterEach(async () => {
    globalStore.set(ReleaseUpdateModel.getInstance().offerAtom, null);
    I18nModel.getInstance().setLanguageSetting("en");
    await I18nModel.getInstance().whenReady();
});

describe("the offered release in Settings › About", () => {
    it("says what it brings in English to an English interface", async () => {
        const html = await shown("en", Offer);
        expect(html).toContain("Opening a tab takes less");
        expect(html).not.toContain("Ouvrir un onglet");
    });

    it("says what it brings in French to a French interface", async () => {
        const html = await shown("fr", Offer);
        expect(html).toContain("Ouvrir un onglet prend moins");
        expect(html).not.toContain("Opening a tab");
    });

    it("says it in English to a French interface when the release has no French notes", async () => {
        const html = await shown("fr", { ...Offer, localized: undefined });
        expect(html).toContain("Opening a tab takes less");
    });
});
