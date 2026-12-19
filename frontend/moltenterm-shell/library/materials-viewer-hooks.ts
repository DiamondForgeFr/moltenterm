// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the materials viewer reads for its stage (FR-MAT-019): the first bytes of a text file, where it is, and the
// capability address of a page or a PDF. Nothing here reaches the network: every address is the app's own backend.

import { leasePreviewResource, PreviewKind } from "@/app/view/preview/preview-capability";
import { getWebServerEndpoint } from "@/util/endpoints";
import { fetch } from "@/util/fetchutil";
import { formatRemoteUri } from "@/util/waveutil";
import { useEffect, useState } from "react";
import { logoUrl } from "../workspace-project";
import { textRangeHeader, TextRead, textRead, ViewerTextCap } from "./materials-viewer-model";

// The first bytes of a local file as text. A file the backend cannot satisfy a range of because it is empty (416) is an
// empty text; any other failure throws.
export async function readLocalText(
    path: string,
    signal?: AbortSignal,
    cap: number = ViewerTextCap
): Promise<TextRead> {
    const response = await fetch(logoUrl(getWebServerEndpoint(), path), {
        headers: { Range: textRangeHeader(cap) },
        redirect: "error",
        signal,
    });
    if (response.status === 416) {
        return { text: "", truncated: false };
    }
    if (!response.ok) {
        throw new Error(`the file cannot be read (${response.status})`);
    }
    return textRead(new Uint8Array(await response.arrayBuffer()), cap);
}

export type LocalText = { status: "loading" } | { status: "ready"; read: TextRead } | { status: "failed" };

// The text of the file at `path`, read again when the path changes; "" reads nothing.
export function useLocalText(path: string): LocalText {
    const [state, setState] = useState<{ path: string; value: LocalText }>({ path: "", value: { status: "loading" } });
    useEffect(() => {
        if (!path) {
            return;
        }
        const controller = new AbortController();
        setState({ path, value: { status: "loading" } });
        readLocalText(path, controller.signal).then(
            (read) => {
                if (!controller.signal.aborted) {
                    setState({ path, value: { status: "ready", read } });
                }
            },
            () => {
                if (!controller.signal.aborted) {
                    setState({ path, value: { status: "failed" } });
                }
            }
        );
        return () => controller.abort();
    }, [path]);
    return state.path === path ? state.value : { status: "loading" };
}

export type PreviewLease = { url: string; failed: boolean };

// The address of a one-resource capability for the local file at `path`: a page under its own policy, or a PDF. The
// lease is renewed while the viewer shows it and revoked when it leaves (preview-capability.ts).
export function usePreviewResource(path: string, kind: PreviewKind): PreviewLease {
    const [state, setState] = useState<{ key: string; url: string; failed: boolean }>({
        key: "",
        url: "",
        failed: false,
    });
    const key = `${kind}:${path}`;
    useEffect(() => {
        if (!path) {
            return;
        }
        setState({ key, url: "", failed: false });
        return leasePreviewResource(
            formatRemoteUri(path, "local"),
            kind,
            (url) => setState({ key, url, failed: false }),
            () => setState((s) => ({ key, url: s.key === key ? s.url : "", failed: true }))
        );
    }, [key]);
    return state.key === key ? { url: state.url, failed: state.failed } : { url: "", failed: false };
}
