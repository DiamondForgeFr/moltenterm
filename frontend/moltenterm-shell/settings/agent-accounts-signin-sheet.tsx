// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The sign-in sheet (FR-ACCT-002, #2904): the whole sign-in of an AI account, in one place beside Settings. It hosts the
// account's sign-in terminal and the browser pane its page loads in (two hidden blocks of the tab, see
// agent-accounts-signin.ts) and follows the agent's procedure: the page in the sheet's browser, the device code large with
// the page beside it, the terminal's prompt, or the end of a sign-in that did not finish. The terminal is always in the
// sheet, folded while a page or a code does the work. It loads on the first sign-in, out of the JS every tab view loads up
// front (NFR-PERF-003, bundle.initialJsMB); agent-accounts-signin-sheet-host.tsx mounts it.

import { SubBlock } from "@/app/block/block";
import type { BlockNodeModel } from "@/app/block/blocktypes";
import { globalStore } from "@/app/store/jotaiStore";
import { getTabModelByTabId, TabModelContext } from "@/app/store/tab-model";
import { RpcApi } from "@/app/store/wshclientapi";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { atoms, getBlockComponentModel, WOS } from "@/store/global";
import { cn, fireAndForget } from "@/util/util";
import { atom, PrimitiveAtom, useAtomValue } from "jotai";
import {
    ChevronDown,
    ChevronRight,
    CircleAlert,
    Copy,
    ExternalLink,
    Info,
    ShieldCheck,
    SquareTerminal,
    X,
} from "lucide-react";
import {
    createContext,
    Fragment,
    memo,
    useContext,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import { createPortal } from "react-dom";
import { BrowserOpenKeyPrefix, consumeOpenRequestsMeta, readOpenRequests } from "../browser/browser-model";
import { isSignInSheetPage } from "../browser/private-page";
import { DialogFrameClass } from "../dialog-frame";
import { useT } from "../i18n/i18n";
import { captureModalInvoker, containModalFocus, topModal } from "../modal-focus";
import { ScrimClass } from "../modal-open";
import { hasProviderMark, ProviderMark } from "../provider-marks/provider-mark";
import { StateMark, type StateMarkKind } from "../state-mark";
import { MoltenButton } from "../suite/button";
import { InlineConfirm } from "../suite/inline-confirm";
import { DominoLoader, GlowRing } from "../suite/suite";
import { useCopiedFlash } from "../suite/use-copied-flash";
import { AccountSignIn, type SignInSheet as SheetState } from "./agent-accounts-signin";
import {
    keyParts,
    marked,
    promptHintKey,
    runFailed,
    sheetMode,
    showsSteps,
    terminalOpen,
} from "./agent-accounts-signin-sheet-model";
import "./agent-accounts-signin-sheet.css";

export type SheetForm = "docked" | "dialog";

const NoBlock = atom<Block>(null) as PrimitiveAtom<Block>;

// Time-ordered, like the ids wsh queues pages with: the pane opens its queue in id order.
function openRequestId(): string {
    return `${Date.now().toString(16).padStart(12, "0")}-${Math.random().toString(16).slice(2, 8)}`;
}

// The browser pane loads nothing until the agent's page is there: a pane with no address would open the default page first.
// So the first page queued for it (by the agent's terminal, or by the sheet's own "Open the page") becomes its address, and
// the pane is drawn from then on; later pages reach it through the queue like any browser panel's. The queue is trusted
// because wavesrv takes writes on the pane from the sign-in terminal and the window only (pkg/molten/metaguard): any
// other terminal of the workspace could otherwise queue a lookalike page under the sheet's footer.
function usePagePane(paneId: string): { started: boolean; open: (url: string) => void } {
    const blockAtom = useMemo(
        () => (paneId ? WOS.getWaveObjectAtom<Block>(WOS.makeORef("block", paneId)) : NoBlock),
        [paneId]
    );
    const block = useAtomValue(blockAtom);
    const meta = block?.meta as Record<string, any>;
    const started = isSignInSheetPage(meta?.url);
    useEffect(() => {
        if (!paneId || started) {
            return;
        }
        const requests = readOpenRequests(meta);
        if (requests.length === 0) {
            return;
        }
        const first = requests.find((r) => !r.engine && isSignInSheetPage(r.url));
        const update: Record<string, any> = { ...consumeOpenRequestsMeta(requests) };
        if (first != null) {
            update.url = first.url;
        }
        fireAndForget(() =>
            RpcApi.SetMetaCommand(TabRpcClient, {
                oref: WOS.makeORef("block", paneId),
                meta: update as MetaType,
            })
        );
    }, [paneId, started, meta]);
    const open = (url: string) => {
        if (!paneId || !isSignInSheetPage(url)) {
            return;
        }
        fireAndForget(() =>
            RpcApi.SetMetaCommand(TabRpcClient, {
                oref: WOS.makeORef("block", paneId),
                meta: { [BrowserOpenKeyPrefix + openRequestId()]: url } as MetaType,
            })
        );
    };
    return { started, open };
}

// What draws a view of the sheet in place of the tab's own block. The preview server has no wavesrv to start a terminal or
// a browser, so it provides stand-ins to look at the sheet's layout; the app provides none.
export type SheetViewDrawer = (blockId: string) => React.ReactNode;
export const SheetViews = createContext<SheetViewDrawer>(null);

// A view of the tab hosted outside any layout: it needs the tab's model and a node model of its own, which a layout node
// would otherwise give it. wantsKeys is the sheet asking for the keyboard (the terminal of a prompt).
const SheetBlock = memo(function SheetBlock({ blockId, wantsKeys }: { blockId: string; wantsKeys: boolean }) {
    const drawStandIn = useContext(SheetViews);
    const tabId = useAtomValue(atoms.staticTabId);
    const tabModel = useMemo(() => getTabModelByTabId(tabId), [tabId]);
    const focusedAtom = useMemo(() => atom(false) as PrimitiveAtom<boolean>, []);
    const nodeModel = useMemo(
        () =>
            ({
                blockId,
                isFocused: focusedAtom,
                isMagnified: atom(false),
                focusNode: () => {},
                toggleMagnify: () => {},
                onClose: () => {},
            }) as BlockNodeModel,
        [blockId, focusedAtom]
    );
    useEffect(() => {
        globalStore.set(focusedAtom, wantsKeys);
    }, [wantsKeys, focusedAtom]);
    useEffect(() => {
        if (!wantsKeys) {
            return;
        }
        // The terminal exists a few frames after the sheet does.
        let frames = 60;
        let frame = 0;
        const focus = () => {
            const view = getBlockComponentModel(blockId)?.viewModel as { giveFocus?: () => boolean };
            if (view?.giveFocus?.() === true || --frames <= 0) {
                return;
            }
            frame = requestAnimationFrame(focus);
        };
        focus();
        return () => cancelAnimationFrame(frame);
    }, [wantsKeys, blockId]);
    if (drawStandIn != null) {
        return (
            <div className="mt-signin-block" data-testid="signin-sheet-block" data-block={blockId}>
                {drawStandIn(blockId)}
            </div>
        );
    }
    return (
        <TabModelContext.Provider value={tabModel}>
            <div className="mt-signin-block" data-testid="signin-sheet-block" data-block={blockId}>
                <SubBlock nodeModel={nodeModel} />
            </div>
        </TabModelContext.Provider>
    );
});

// A sentence translated whole, its key caps and code between the marks of agent-accounts-signin-sheet-model.ts.
function Marked({ text, as }: { text: string; as: "kbd" | "code" }) {
    const Tag = as;
    return (
        <>
            {keyParts(text).map((part, i) =>
                part.key ? <Tag key={i}>{part.text}</Tag> : <Fragment key={i}>{part.text}</Fragment>
            )}
        </>
    );
}

function SheetTitleMark({ agentId }: { agentId: string }) {
    if (!hasProviderMark(agentId)) {
        return null;
    }
    return <ProviderMark agent={agentId} slot={18} />;
}

function StepsStrip() {
    const t = useT();
    const steps: { key: string; kind: StateMarkKind; step: string }[] = [
        { key: "started", kind: "ready", step: "done" },
        { key: "page", kind: "running", step: "current" },
        { key: "back", kind: "draft", step: "next" },
    ];
    return (
        <div className="mt-signin-steps" data-testid="signin-sheet-steps">
            {steps.map((s) => (
                <span key={s.key} data-step={s.step}>
                    <StateMark kind={s.kind} />
                    {t(`accounts.signInSheet.step.${s.key}`)}
                </span>
            ))}
        </div>
    );
}

function CodeBlock({
    sheet,
    strip,
    pageOpen,
    onOpen,
}: {
    sheet: SheetState;
    strip: boolean;
    pageOpen: boolean;
    onOpen: (url: string) => void;
}) {
    const t = useT();
    const code = sheet.code;
    const [copied, flashCopied] = useCopiedFlash();
    const copy = () => {
        fireAndForget(async () => {
            await navigator.clipboard?.writeText(code.code);
            flashCopied();
        });
    };
    const buttons = (
        <>
            {code.url != null && !pageOpen ? (
                <MoltenButton
                    variant="primary"
                    size="md"
                    type="button"
                    className="inline-flex items-center gap-1.5"
                    data-testid="signin-sheet-open-page"
                    onClick={() => onOpen(code.url)}
                >
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                    {t("accounts.signInSheet.code.open")}
                </MoltenButton>
            ) : null}
            <MoltenButton
                variant="secondary"
                size={strip ? "sm" : "md"}
                type="button"
                className="inline-flex items-center gap-1.5"
                data-testid="signin-sheet-copy-code"
                onClick={copy}
            >
                <Copy className="h-3.5 w-3.5" aria-hidden />
                {copied ? t("accounts.signInSheet.code.copied") : t("accounts.signInSheet.code.copy")}
            </MoltenButton>
        </>
    );
    if (strip) {
        return (
            <div className="mt-signin-code-strip" data-testid="signin-sheet-code">
                <span className="mt-signin-code-value" data-testid="signin-sheet-code-value">
                    {code.code}
                </span>
                <span className="mt-signin-fill" />
                {buttons}
            </div>
        );
    }
    return (
        <div className="mt-signin-code" data-testid="signin-sheet-code">
            <p>
                {t(code.url != null ? "accounts.signInSheet.code.lead" : "accounts.signInSheet.code.leadNoPage", {
                    agent: sheet.agentName,
                    name: sheet.account.name,
                })}
            </p>
            <span className="mt-signin-code-value" data-testid="signin-sheet-code-value">
                {code.code}
            </span>
            <span className="mt-signin-code-acts">{buttons}</span>
            <span className="mt-signin-code-wait">
                <DominoLoader />
                {t("accounts.signInSheet.code.waiting")}
            </span>
        </div>
    );
}

// The sheet's own shell when it is a dialog: the suite's frame over the window (the scrim, the turning light, the focus kept
// inside), without a header of its own since the sheet has one. Escape asks like the close button does, but never from the
// terminal, where the agent has its own use of it; a press on the backdrop closes nothing, so a sign-in is never lost by a
// stray click.
function SheetDialog({
    label,
    onEscape,
    children,
}: {
    label: string;
    onEscape: () => void;
    children: React.ReactNode;
}) {
    const dialogRef = useRef<HTMLDivElement>(null);
    const [invoker] = useState(captureModalInvoker);
    const escape = useRef(onEscape);
    escape.current = onEscape;
    useLayoutEffect(() => {
        const dialog = dialogRef.current;
        const release = containModalFocus(dialog, invoker);
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== "Escape" || topModal() !== dialog) {
                return;
            }
            if ((e.target as HTMLElement)?.closest?.(".mt-signin-term") != null) {
                return;
            }
            e.preventDefault();
            e.stopImmediatePropagation();
            escape.current();
        };
        document.addEventListener("keydown", onKey, true);
        return () => {
            document.removeEventListener("keydown", onKey, true);
            release();
        };
    }, [invoker]);
    return createPortal(
        <div
            className={cn("fixed inset-0 z-[9600] flex items-center justify-center", ScrimClass)}
            data-role="signin-sheet"
        >
            <div
                ref={dialogRef}
                role="dialog"
                aria-modal="true"
                aria-label={label}
                tabIndex={-1}
                className={cn(DialogFrameClass, "mt-signin-dialog")}
            >
                {children}
                <GlowRing on />
            </div>
        </div>,
        document.body
    );
}

export function SignInSheet({ id, form }: { id: string; form: SheetForm }) {
    const t = useT();
    const model = AccountSignIn.getInstance();
    const sheets = useAtomValue(model.sheetsAtom);
    const runs = useAtomValue(model.runsAtom);
    const sheet = sheets[id];
    const run = runs[id];
    const pane = usePagePane(sheet?.paneId);
    if (sheet == null) {
        return null;
    }
    const mode = sheetMode({ procedure: sheet.procedure, run, hasPage: pane.started, code: sheet.code });
    const open = terminalOpen(mode, sheet.termOpen);
    const failed = runFailed(run);
    const title = t("accounts.signIn.title", { agent: sheet.agentName, name: sheet.account.name });
    const subKey = mode === "failed" ? "failed" : mode === "code" ? "code" : mode === "prompt" ? "prompt" : "page";
    const hintKey = promptHintKey(sheet.procedure);
    const failedKey =
        run?.state === "notfinished" ? "accounts.signInSheet.failed.notfinished" : "accounts.signInSheet.failed.ended";
    const closeLabel = failed
        ? t("accounts.signInSheet.close")
        : t("accounts.signInSheet.cancelAria", { name: sheet.account.name });
    const showCommand = sheet.procedure?.command != null && sheet.procedure.command !== "";

    const head = (
        <header className="mt-signin-head">
            <div className="mt-signin-title">
                <SheetTitleMark agentId={sheet.agentId} />
                <span data-testid="signin-sheet-title">{title}</span>
                <MoltenButton
                    variant="icon"
                    type="button"
                    aria-label={closeLabel}
                    data-tip={closeLabel}
                    data-testid="signin-sheet-x"
                    onClick={() => model.requestClose(id)}
                >
                    <X className="h-3.5 w-3.5" aria-hidden />
                </MoltenButton>
            </div>
            <div className="mt-signin-sub" data-testid="signin-sheet-sub">
                <Marked text={t(`accounts.signInSheet.sub.${subKey}`, { folder: marked(sheet.folder) })} as="code" />
            </div>
            {showsSteps(mode) ? <StepsStrip /> : null}
        </header>
    );

    let top: React.ReactNode = null;
    if (mode === "opening") {
        top = (
            <div className="mt-signin-wait" data-testid="signin-sheet-opening">
                <DominoLoader />
                <span>{t("accounts.signInSheet.opening", { agent: sheet.agentName })}</span>
            </div>
        );
    } else if (mode === "page") {
        top = (
            <>
                {sheet.code != null ? <CodeBlock sheet={sheet} strip pageOpen onOpen={pane.open} /> : null}
                <div className="mt-signin-browser" data-testid="signin-sheet-page">
                    <SheetBlock blockId={sheet.paneId} wantsKeys={false} />
                </div>
            </>
        );
    } else if (mode === "code") {
        top = <CodeBlock sheet={sheet} strip={false} pageOpen={false} onOpen={pane.open} />;
    } else if (mode === "prompt") {
        top = (
            <div className="mt-signin-hint" data-testid="signin-sheet-hint">
                <Info aria-hidden />
                <span>
                    <Marked
                        text={t(hintKey, {
                            slash: marked(sheet.procedure?.slash ?? ""),
                            enter: marked(t("accounts.signInSheet.key.enter")),
                        })}
                        as="kbd"
                    />
                </span>
            </div>
        );
    } else {
        top = (
            <div className="mt-signin-hint" data-tone="danger" role="alert" data-testid="signin-sheet-failed">
                <CircleAlert aria-hidden />
                <span>{t(failedKey, { code: run?.exitCode ?? 0 })}</span>
            </div>
        );
    }

    const body = (
        <div className="mt-signin-body" data-mode={mode} data-testid="signin-sheet-body">
            {top}
            <div
                key="term"
                className="mt-signin-term"
                data-open={open ? "" : undefined}
                data-testid="signin-sheet-terminal"
            >
                <MoltenButton
                    variant="ghost"
                    size="sm"
                    type="button"
                    className="mt-signin-term-head"
                    aria-expanded={open}
                    data-testid="signin-sheet-terminal-head"
                    onClick={() => model.toggleTerminal(id, !open)}
                >
                    {open ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
                    <SquareTerminal aria-hidden />
                    <span>{t("accounts.signInSheet.terminal")}</span>
                    <span className="mt-signin-fill" />
                    {showCommand ? <span className="mt-signin-cmd">{sheet.procedure.command}</span> : null}
                </MoltenButton>
                <div className="mt-signin-term-body">
                    <SheetBlock blockId={sheet.terminalId} wantsKeys={mode === "prompt" && open && !sheet.confirming} />
                </div>
            </div>
        </div>
    );

    let foot: React.ReactNode;
    if (sheet.confirming) {
        foot = (
            <InlineConfirm
                label={t("accounts.signInSheet.confirm.title", { name: sheet.account.name })}
                tone="warning"
                layout="row"
                data-testid="signin-sheet-confirm"
                onEscape={() => model.keepSigningIn(id)}
                actions={
                    <>
                        <MoltenButton
                            variant="secondary"
                            size="sm"
                            type="button"
                            autoFocus
                            data-testid="signin-sheet-keep"
                            onClick={() => model.keepSigningIn(id)}
                        >
                            {t("accounts.signInSheet.confirm.keep")}
                        </MoltenButton>
                        <MoltenButton
                            variant="destructive"
                            size="sm"
                            type="button"
                            data-testid="signin-sheet-stop"
                            onClick={() => fireAndForget(() => model.cancel(id))}
                        >
                            {t("accounts.signInSheet.confirm.stop")}
                        </MoltenButton>
                    </>
                }
            >
                {t("accounts.signInSheet.confirm.title", { name: sheet.account.name })}
            </InlineConfirm>
        );
    } else if (failed) {
        foot = (
            <>
                <span className="mt-signin-fill" />
                <MoltenButton
                    variant="secondary"
                    size="sm"
                    type="button"
                    data-testid="signin-sheet-close"
                    onClick={() => fireAndForget(() => model.close(id))}
                >
                    {t("accounts.signInSheet.close")}
                </MoltenButton>
                <MoltenButton
                    variant="primary"
                    size="sm"
                    type="button"
                    data-testid="signin-sheet-retry"
                    onClick={() => fireAndForget(() => model.retry(id))}
                >
                    {t("accounts.signInSheet.retry")}
                </MoltenButton>
            </>
        );
    } else {
        foot = (
            <>
                {mode === "page" || mode === "opening" ? (
                    <>
                        <ShieldCheck aria-hidden />
                        <span className="mt-signin-fill">{t("accounts.signInSheet.shared")}</span>
                    </>
                ) : (
                    <span className="mt-signin-fill" />
                )}
                <MoltenButton
                    variant="secondary"
                    size="sm"
                    type="button"
                    data-testid="signin-sheet-cancel"
                    onClick={() => model.requestClose(id)}
                >
                    {t("accounts.signInSheet.cancel")}
                </MoltenButton>
            </>
        );
    }

    const sheetEl = (
        <aside
            className="mt-signin-sheet"
            data-form={form}
            data-mode={mode}
            data-testid="signin-sheet"
            data-account={id}
            aria-label={t("accounts.signInSheet.aria", { agent: sheet.agentName, name: sheet.account.name })}
        >
            {head}
            {body}
            <footer className="mt-signin-foot" data-testid="signin-sheet-foot">
                {foot}
            </footer>
        </aside>
    );
    if (form === "docked") {
        return sheetEl;
    }
    return (
        <SheetDialog label={title} onEscape={() => model.requestClose(id)}>
            {sheetEl}
        </SheetDialog>
    );
}
