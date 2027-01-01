// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The whole of a request, unfolded in its entry (FR-CONV-007, #3166): the comments with their pictures, what it is about, what
// is asked, who answers, and the raw text at the end. wavesrv keeps it for 30 days; after that the entry stays and this says so.
// Loaded when a request is first unfolded.

import { useEffect, useId, useState } from "react";
import { imageSource } from "../companion/companion-tips-model";
import { useLocale, useT } from "../i18n/i18n";
import { DominoLoader } from "../suite/suite";
import { when } from "../time-format";
import { useFold } from "./conversation-env";
import { FoldButton, senderName, useRequestWords } from "./conversation-request";
import { originText } from "./request-brokk";
import { isBrokks, useRequestPicture, useRequestsEnv } from "./request-context";
import { ConvRequest, RequestComment, RequestKeptDays, RequestWhole } from "./request-model";
import { fileNote, leftText, requestAsk, requestHappened } from "./request-text";

export type Read = { state: "loading" | "failed" | "gone" } | { state: "ready"; whole: RequestWhole };

function useWhole(request: ConvRequest): Read {
    const { whole } = useRequestsEnv();
    const [read, setRead] = useState<Read>({ state: request.gone ? "gone" : "loading" });
    useEffect(() => {
        if (request.gone) {
            setRead({ state: "gone" });
            return;
        }
        if (whole == null) {
            setRead({ state: "failed" });
            return;
        }
        let left = false;
        setRead({ state: "loading" });
        whole(request.id).then(
            (found) => !left && setRead(found == null ? { state: "gone" } : { state: "ready", whole: found }),
            () => !left && setRead({ state: "failed" })
        );
        return () => {
            left = true;
        };
    }, [whole, request.id, request.gone]);
    return read;
}

function CommentRow({ request, comment }: { request: ConvRequest; comment: RequestComment }) {
    const t = useT();
    const { enlarge } = useRequestsEnv();
    const image = useRequestPicture(request.id, comment.n, !!comment.picture);
    return (
        <li className="mt-conv-req-comment" data-testid="request-comment">
            <span className="mt-conv-req-num">{comment.n}</span>
            {image === null ? null : (
                <button
                    type="button"
                    className="mt-conv-req-pic"
                    aria-label={t("conversation.request.picture.open", { n: comment.n })}
                    onClick={() => enlarge?.({ id: request.id, n: comment.n, comment: comment.text ?? "" })}
                >
                    {image == null ? (
                        <DominoLoader label={t("common.loading")} />
                    ) : (
                        <img src={imageSource(image)} alt="" draggable={false} />
                    )}
                </button>
            )}
            <p>
                {comment.text}
                {comment.element ? <small>{comment.element}</small> : null}
            </p>
        </li>
    );
}

function Part({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <>
            <h4>{title}</h4>
            {children}
        </>
    );
}

// Where a request of MoltenTerm's own comes from (#2149): the short form says it, so it stands after the whole is no longer kept.
function Origin({ request }: { request: ConvRequest }) {
    const words = useRequestWords();
    const locale = useLocale();
    const time = { moment: when(request.at, "moment", { locale }), clock: when(request.at, "clock", { locale }) };
    return (
        <Part title={words.t("conversation.request.part.origin")}>
            <p data-testid="request-origin">{originText(words, request, time)}</p>
        </Part>
    );
}

function Whole({ request, whole }: { request: ConvRequest; whole: RequestWhole }) {
    const words = useRequestWords();
    const { t, tCount } = words;
    const { brokk } = useRequestsEnv();
    const comments = whole.comments ?? [];
    const left = whole.left ?? [];
    const files = whole.files ?? [];
    const happened = requestHappened(words, request);
    // A question or a message of the developer is the entry's sentence already.
    const own = whole.asked && whole.asked !== request.params?.text ? whole.asked : "";
    const asked = own || requestAsk(words, request);
    const filesTitle = request.kind === "carry" ? "conflicts" : "files";
    const part = (name: string) => t(`conversation.request.part.${name}`);
    return (
        <>
            {comments.length > 0 ? (
                <ol className="mt-conv-req-comments">
                    {comments.map((comment) => (
                        <CommentRow key={comment.n} request={request} comment={comment} />
                    ))}
                </ol>
            ) : null}
            {whole.context ? (
                <Part title={part("context")}>
                    <p>{whole.context}</p>
                </Part>
            ) : null}
            {happened !== "" ? (
                <Part title={part("happened")}>
                    <p>{happened}</p>
                </Part>
            ) : null}
            {left.length > 0 ? (
                <Part title={part(isBrokks(request, brokk) ? "then" : "left")}>
                    <ul>
                        {left.map((one, index) => (
                            <li key={index}>{leftText(words, one)}</li>
                        ))}
                    </ul>
                </Part>
            ) : null}
            {asked !== "" ? (
                <Part title={part("asked")}>
                    <p>{asked}</p>
                </Part>
            ) : null}
            {files.length > 0 ? (
                <Part title={tCount(`conversation.request.part.${filesTitle}`, files.length)}>
                    {files.map((file, index) => (
                        <p key={index} className="mt-conv-req-file">
                            <span className="mt-conv-req-mark" data-kind="file">
                                <span className="mt-conv-req-label">@{file.name}</span>
                            </span>
                            {fileNote(words, file)}
                        </p>
                    ))}
                </Part>
            ) : null}
            {request.reply ? (
                <Part title={part("reply")}>
                    <p>
                        {request.to
                            ? t("conversation.request.replyTo", { to: request.to, name: senderName(words, request) })
                            : t("conversation.request.replyToUnnamed", { name: senderName(words, request) })}
                    </p>
                </Part>
            ) : null}
        </>
    );
}

function RawText({ request, text }: { request: ConvRequest; text: string }) {
    const t = useT();
    const id = useId();
    const [shown, setShown] = useFold(`request:${request.id}:raw`, false);
    return (
        <div className="mt-conv-req-raw">
            <FoldButton open={shown} onToggle={() => setShown(!shown)} controls={id} testId="request-raw-toggle">
                {t("conversation.request.raw")}
            </FoldButton>
            {shown ? (
                <pre
                    id={id}
                    tabIndex={0}
                    role="region"
                    aria-label={t("conversation.request.raw")}
                    data-testid="request-raw"
                >
                    {text}
                </pre>
            ) : null}
        </div>
    );
}

// What was typed, then the brief it points at. The transcript's own message stands for a line wavesrv keeps no more, or never
// kept (a page of a private browser).
function rawOf(message: string, read: Read): string {
    if (read.state !== "ready") {
        return message;
    }
    const line = read.whole.line || message;
    return read.whole.brief ? `${line}\n\n${read.whole.brief}` : line;
}

export function RequestDetail({ request, message }: { request: ConvRequest; message: string }) {
    return <DetailOf request={request} message={message} read={useWhole(request)} />;
}

// The detail once the question to wavesrv is answered, or while it is not.
export function DetailOf({ request, message, read }: { request: ConvRequest; message: string; read: Read }) {
    const t = useT();
    const { brokk } = useRequestsEnv();
    const origin = isBrokks(request, brokk) ? <Origin request={request} /> : null;
    if (read.state === "loading") {
        return (
            <>
                {origin}
                <p className="mt-conv-req-note" data-testid="request-loading">
                    <DominoLoader className="mt-dominos-icon" />
                    {t("conversation.request.loading")}
                </p>
            </>
        );
    }
    return (
        <>
            {origin}
            {read.state === "ready" ? <Whole request={request} whole={read.whole} /> : null}
            {read.state === "gone" ? (
                <p data-testid="request-gone">{t("conversation.request.gone", { days: RequestKeptDays })}</p>
            ) : null}
            {read.state === "failed" ? <p data-testid="request-failed">{t("conversation.request.failed")}</p> : null}
            <RawText request={request} text={rawOf(message, read)} />
        </>
    );
}
