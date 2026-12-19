// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The files the viewer never reads (AC5, FR-MAT-019, #3004) are at least the ones the capture of a material never keeps
// (`forbidden` in pkg/molten/materials/guard.go, FR-MAT-001): the viewer mirrors that rule in the browser, and this test
// reads the Go file so that a name or an extension added there is held back here too. The Go file is read while the test
// file is collected.

import { readFileSync } from "fs";
import { resolve } from "path";
import { describe, expect, it } from "vitest";
import { isSensitiveFile } from "./materials-viewer-model";

const Guard = readFileSync(resolve(__dirname, "../../../pkg/molten/materials/guard.go"), "utf8");

function quoted(declaration: RegExp): string[] {
    const body = Guard.match(declaration)?.[1] ?? "";
    return [...body.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

const ForbiddenNames = quoted(/var forbiddenNames = \[\]string\{([^}]*)\}/);
const ForbiddenExts = quoted(/var forbiddenExts = map\[string\]bool\{([^}]*)\}/);

describe("the files the viewer holds back, against the capture's own rule", () => {
    it("reads the lists of the Go file, and finds them", () => {
        expect(ForbiddenNames).toContain(".npmrc");
        expect(ForbiddenNames).toContain("credentials");
        expect(ForbiddenExts).toContain(".pem");
        expect(Guard).toContain('strings.HasPrefix(lower, ".env")');
        expect(Guard).toContain('strings.HasPrefix(lower, "id_")');
    });

    it("holds back every name the capture never keeps, in any folder and in any case", () => {
        for (const name of ForbiddenNames) {
            expect(isSensitiveFile(`/w/${name}`), name).toBe(true);
            expect(isSensitiveFile(`/w/sub/${name.toUpperCase()}`), name).toBe(true);
        }
    });

    it("holds back every extension the capture never keeps", () => {
        for (const ext of ForbiddenExts) {
            expect(isSensitiveFile(`/w/server${ext}`), ext).toBe(true);
            expect(isSensitiveFile(`/w/server${ext.toUpperCase()}`), ext).toBe(true);
        }
    });

    it("holds back what starts with .env or id_, as the capture does, and not a name that only contains them", () => {
        for (const name of [
            ".env",
            ".env.local",
            ".env-local",
            ".envrc",
            ".environment",
            "id_rsa",
            "id_ed25519.pub",
            "id_x",
        ]) {
            expect(isSensitiveFile(`/w/${name}`), name).toBe(true);
        }
        for (const name of ["environment.json", "valid_ids.csv", "grid_rsa.md", "keys.md"]) {
            expect(isSensitiveFile(`/w/${name}`), name).toBe(false);
        }
    });

    it("holds back more than the capture refuses to keep, by what the name says", () => {
        for (const name of [
            "prod.env",
            "staging.ENV",
            "secrets.yaml",
            "secret.json",
            "prod-secrets.toml",
            ".secrets",
            "app.secrets.yml",
        ]) {
            expect(isSensitiveFile(`/w/${name}`), name).toBe(true);
        }
        for (const name of [
            "id.pkcs12",
            "service.p8",
            "key.jks",
            "a.keystore",
            ".pgpass",
            ".htpasswd",
            "kubeconfig",
            "prod.tfvars",
        ]) {
            expect(isSensitiveFile(`/w/${name}`), name).toBe(true);
        }
    });

    it("leaves a note that is about secrets, and an ordinary file, to be read", () => {
        for (const name of [
            "secrets-policy.md",
            "secret-santa.txt",
            "notes.md",
            "report.pdf",
            "mockup.html",
            "fixtures.json",
        ]) {
            expect(isSensitiveFile(`/w/${name}`), name).toBe(false);
        }
    });
});
