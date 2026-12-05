// Copyright 2025, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0
// MOLTENTERM-PATCH (#805): PDF subframes receive a resource capability, never general backend credentials.

import { Button } from "@/app/element/button";
import { CenteredDiv } from "@/app/element/quickelems";
import { globalStore } from "@/app/store/jotaiStore";
import { getWebServerEndpoint } from "@/util/endpoints";
import { formatRemoteUri } from "@/util/waveutil";
import { useAtomValue } from "jotai";
import { useEffect, useState } from "react";
import { TransformComponent, TransformWrapper, useControls } from "react-zoom-pan-pinch";
import { useT } from "../../../moltenterm-shell/i18n/i18n";
import type { SpecializedViewProps } from "./preview";
import { leasePDFPreview } from "./preview-capability";

function PDFPreview({ path }: { path: string }) {
    const t = useT();
    const [url, setUrl] = useState("");
    const [failed, setFailed] = useState(false);
    useEffect(
        () =>
            leasePDFPreview(
                path,
                (url) => {
                    setUrl(url);
                    setFailed(false);
                },
                () => setFailed(true)
            ),
        [path]
    );
    if (!url) return <CenteredDiv>{t(failed ? "wave.files.pdfUnavailable" : "common.loading")}</CenteredDiv>;
    return <iframe src={url} width="100%" height="100%" name="pdfview" referrerPolicy="no-referrer" />;
}

function ImageZoomControls() {
    const { zoomIn, zoomOut, resetTransform } = useControls();

    return (
        <div className="absolute flex flex-row z-[2] top-0 right-0 p-[5px] gap-1">
            {/* MOLTENTERM-PATCH (#2661): the suite's tip, not a native title; the icon buttons are named for assistive technology */}
            <Button onClick={() => zoomIn()} aria-label="Zoom In" data-tip="Zoom In" className="py-1 px-[5px]">
                <i className="fa-sharp fa-plus" />
            </Button>
            <Button onClick={() => zoomOut()} aria-label="Zoom Out" data-tip="Zoom Out" className="py-1 px-[5px]">
                <i className="fa-sharp fa-minus" />
            </Button>
            <Button
                onClick={() => resetTransform()}
                aria-label="Reset Zoom"
                data-tip="Reset Zoom"
                className="py-1 px-[5px]"
            >
                <i className="fa-sharp fa-rotate-left" />
            </Button>
        </div>
    );
}

function StreamingImagePreview({ url }: { url: string }) {
    return (
        <div className="flex flex-row h-full overflow-hidden items-center justify-center relative">
            <TransformWrapper initialScale={1} centerOnInit pinch={{ step: 10 }}>
                {({ zoomIn, zoomOut, resetTransform, ...rest }) => (
                    <>
                        <ImageZoomControls />
                        <TransformComponent wrapperClass="!h-full !w-full">
                            <img src={url} className="z-[1]" />
                        </TransformComponent>
                    </>
                )}
            </TransformWrapper>
        </div>
    );
}

function StreamingPreview({ model }: SpecializedViewProps) {
    useEffect(() => {
        model.refreshCallback = () => {
            globalStore.set(model.refreshVersion, (v) => v + 1);
        };
        return () => {
            model.refreshCallback = null;
        };
    }, []);
    const conn = useAtomValue(model.connection);
    const fileInfo = useAtomValue(model.statFile);
    const refreshVersion = useAtomValue(model.refreshVersion);
    const filePath = fileInfo.path;
    const remotePath = formatRemoteUri(filePath, conn);
    const usp = new URLSearchParams();
    usp.set("path", remotePath);
    const streamingUrl = `${getWebServerEndpoint()}/wave/stream-file?${usp.toString()}`;
    if (fileInfo.mimetype === "application/pdf") {
        return (
            <div className="flex flex-row h-full overflow-hidden items-center justify-center p-[5px]">
                <PDFPreview key={`${remotePath}:${refreshVersion}`} path={remotePath} />
            </div>
        );
    }
    if (fileInfo.mimetype.startsWith("video/")) {
        return (
            <div className="flex flex-row h-full overflow-hidden items-center justify-center">
                <video controls src={streamingUrl} className="w-full h-full p-[10px] object-contain" />
            </div>
        );
    }
    if (fileInfo.mimetype.startsWith("audio/")) {
        return (
            <div className="flex flex-row h-full overflow-hidden items-center justify-center">
                <audio controls src={streamingUrl} className="w-full h-full p-[10px] object-contain" />
            </div>
        );
    }
    if (fileInfo.mimetype.startsWith("image/")) {
        return <StreamingImagePreview url={streamingUrl} />;
    }
    return <CenteredDiv>Preview Not Supported</CenteredDiv>;
}

export { StreamingPreview };
