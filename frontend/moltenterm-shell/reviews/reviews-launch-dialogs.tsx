// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The dialogs of Launch in the Reviews view (FR-REV-031): a step's log, the confirmation that names what a launch
// replaces and loses, and the recipe. Loaded when one opens (#2200): reviews-launch.tsx imports this module on demand.

import { cn, fireAndForget } from "@/util/util";
import { useEffect, useMemo, useRef, useState } from "react";
import { DialogFrame } from "../dialog-frame";
import { useT } from "../i18n/i18n";
import { errorPhrase, Phrase, useWordPhrase } from "../i18n/phrase";
import { MoltenButton } from "../suite/button";
import { TextField } from "../suite/fields";
import { Callout } from "../suite/labels";
import { DominoLoader } from "../suite/suite";
import { TabActivity } from "../tab-activity";
import { LaunchAsk, LaunchModel } from "./reviews-launch-client";
import {
    LaunchPlan,
    launchPlanLines,
    LaunchRecipe,
    LaunchRecipeAnswer,
    launchRecipeDraft,
    launchRecipeNeeded,
    launchRecipeProblem,
    LaunchState,
    LaunchStep,
    launchStepTitle,
    launchTargetLabel,
    parsePort,
} from "./reviews-launch-model";
import { StepMark } from "./reviews-launch-parts";

const LogPollMs = 1000;

export function LaunchLogDialog({
    dir,
    state,
    step,
    onStep,
    onClose,
}: {
    dir: string;
    state: LaunchState;
    step: string;
    onStep: (step: string) => void;
    onClose: () => void;
}) {
    const t = useT();
    const [text, setText] = useState("");
    const preRef = useRef<HTMLPreElement>(null);
    const current: LaunchStep = state.steps.find((s) => s.id === step);
    const live = current?.state === "running" || (current?.kind === "server" && current?.state === "done");
    useEffect(() => {
        let from = 0;
        let cancelled = false;
        setText("");
        const read = async () => {
            try {
                const chunk = await LaunchModel.getInstance().log(dir, step, from);
                if (cancelled || chunk == null) {
                    return;
                }
                if (chunk.text) {
                    setText((prev) => (from === 0 ? chunk.text : prev + chunk.text));
                }
                from = chunk.size;
            } catch {
                // The log may not exist yet: the step has not started.
            }
        };
        fireAndForget(read);
        if (!live) {
            return () => {
                cancelled = true;
            };
        }
        const stopPolling = TabActivity.getInstance().every(
            { active: LogPollMs, visible: LogPollMs },
            () => fireAndForget(read),
            "launch-log"
        );
        return () => {
            cancelled = true;
            stopPolling();
        };
    }, [dir, step, live, state.id]);
    useEffect(() => {
        preRef.current?.scrollTo?.({ top: preRef.current.scrollHeight });
    }, [text]);
    return (
        <DialogFrame
            role="reviews-launch-log"
            title={t("reviews.launch.logTitle", { target: launchTargetLabel(t, state.target) })}
            subtitle={current ? launchStepTitle(t, current) : step}
            widthClass="w-[720px]"
            onEscape={onClose}
            onBackdrop={onClose}
            buttons={
                <MoltenButton
                    variant="secondary"
                    type="button"
                    className="flex shrink-0 items-center gap-1.5 px-2 py-1"
                    onClick={onClose}
                >
                    {t("common.close")}
                </MoltenButton>
            }
        >
            <div className="flex flex-wrap gap-1.5">
                {state.steps.map((s) => (
                    <button
                        key={s.id}
                        type="button"
                        onClick={() => onStep(s.id)}
                        aria-pressed={s.id === step}
                        className={cn(
                            "flex shrink-0 cursor-pointer items-center gap-1 rounded-4 border border-border px-1.5 py-0.5 text-11 leading-4 text-secondary hover:bg-hover hover:text-primary",
                            s.id === step && "border-accent text-primary"
                        )}
                    >
                        <StepMark state={s.state} />
                        {launchStepTitle(t, s)}
                    </button>
                ))}
            </div>
            {current?.run ? <code className="text-11 break-all text-muted">{current.run}</code> : null}
            <pre
                ref={preRef}
                className="max-h-[50vh] min-h-32 overflow-auto rounded-4 border border-border bg-surface-1 p-2 font-mono text-11 leading-4 whitespace-pre-wrap"
                data-testid="reviews-launch-log"
            >
                {text || t("reviews.launch.logEmpty")}
            </pre>
        </DialogFrame>
    );
}

// The dialogs of one Launch ask: the recipe when none is confirmed (or when asked), then the confirmation of what the
// launch replaces. Mounted by LaunchDialogs (reviews-launch.tsx) while an ask is open.
export function LaunchAskDialogs({ ask, trunk }: { ask: LaunchAsk; trunk: string }) {
    const model = LaunchModel.getInstance();
    const [recipeAnswer, setRecipeAnswer] = useState<LaunchRecipeAnswer>(null);
    const [plan, setPlan] = useState<LaunchPlan>(null);
    const word = useWordPhrase();
    const [phase, setPhase] = useState<"loading" | "recipe" | "confirm" | "error">(null);
    const [error, setError] = useState<Phrase>(null);
    const loadPlan = async (current: LaunchAsk) => {
        setPhase("loading");
        try {
            setPlan(await model.plan(current.dir, current.target));
            setPhase("confirm");
        } catch (e) {
            setError(errorPhrase(e));
            setPhase("error");
        }
    };
    useEffect(() => {
        setPlan(null);
        setRecipeAnswer(null);
        setError(null);
        if (ask == null) {
            setPhase(null);
            return;
        }
        setPhase("loading");
        fireAndForget(async () => {
            try {
                const answer = await model.recipe(ask.dir);
                setRecipeAnswer(answer);
                if (ask.recipeOnly || launchRecipeNeeded(answer)) {
                    setPhase("recipe");
                    return;
                }
                await loadPlan(ask);
            } catch (e) {
                setError(errorPhrase(e));
                setPhase("error");
            }
        });
    }, [ask]);
    if (ask == null || phase == null || phase === "loading") {
        return null;
    }
    if (phase === "error") {
        return <LaunchErrorDialog text={word(error)} onClose={() => model.closeAsk()} />;
    }
    if (phase === "recipe") {
        return (
            <LaunchRecipeDialog
                dir={ask.dir}
                answer={recipeAnswer}
                launching={!ask.recipeOnly}
                onCancel={() => model.closeAsk()}
                onSaved={(answer) => {
                    setRecipeAnswer(answer);
                    if (ask.recipeOnly) {
                        model.closeAsk();
                        return;
                    }
                    fireAndForget(() => loadPlan(ask));
                }}
            />
        );
    }
    return (
        <LaunchConfirmDialog
            ask={ask}
            plan={plan}
            trunk={trunk}
            onEditRecipe={() => setPhase("recipe")}
            onCancel={() => model.closeAsk()}
        />
    );
}

function LaunchErrorDialog({ text, onClose }: { text: string; onClose: () => void }) {
    const t = useT();
    return (
        <DialogFrame
            role="reviews-launch-error"
            title={t("reviews.launch.errorTitle")}
            onEscape={onClose}
            onBackdrop={onClose}
            buttons={
                <MoltenButton
                    variant="secondary"
                    type="button"
                    className="flex shrink-0 items-center gap-1.5 px-2 py-1"
                    onClick={onClose}
                >
                    {t("common.close")}
                </MoltenButton>
            }
        >
            <p className="text-danger" role="alert">
                {text}
            </p>
        </DialogFrame>
    );
}

function LaunchConfirmDialog({
    ask,
    plan,
    trunk,
    onEditRecipe,
    onCancel,
}: {
    ask: LaunchAsk;
    plan: LaunchPlan;
    trunk: string;
    onEditRecipe: () => void;
    onCancel: () => void;
}) {
    const t = useT();
    const word = useWordPhrase();
    const [starting, setStarting] = useState(false);
    const [error, setError] = useState<Phrase>(null);
    const lines = useMemo(() => launchPlanLines(t, plan, ask.target, trunk), [t, plan, ask.target, trunk]);
    const dirty = plan.dirtycount > 0;
    const label = launchTargetLabel(t, ask.target, trunk);
    const start = () => {
        if (starting) {
            return;
        }
        setStarting(true);
        setError(null);
        fireAndForget(async () => {
            try {
                await LaunchModel.getInstance().start(ask.dir, ask.target, dirty, plan.holders.length > 0);
                LaunchModel.getInstance().closeAsk();
            } catch (e) {
                setError(errorPhrase(e));
                setStarting(false);
            }
        });
    };
    return (
        <DialogFrame
            role="reviews-launch-confirm"
            title={
                ask.target.kind === "trunk"
                    ? t("reviews.launch.confirm.backTitle", { trunk: label })
                    : t("reviews.launch.confirm.title", { target: label })
            }
            subtitle={ask.target.title}
            widthClass="w-[560px]"
            onEscape={onCancel}
            buttons={
                <>
                    <MoltenButton
                        variant="secondary"
                        type="button"
                        className="mr-auto flex shrink-0 items-center gap-1.5 px-2 py-1"
                        onClick={onEditRecipe}
                        data-testid="reviews-launch-confirm-recipe"
                    >
                        {t("reviews.launch.recipe.edit")}
                    </MoltenButton>
                    <MoltenButton
                        variant="secondary"
                        type="button"
                        className="flex shrink-0 items-center gap-1.5 px-2 py-1"
                        onClick={onCancel}
                        data-testid="reviews-launch-confirm-cancel"
                    >
                        {t("common.cancel")}
                    </MoltenButton>
                    <MoltenButton
                        variant="primary"
                        type="button"
                        className="flex items-center gap-1.5 rounded-4 py-1"
                        aria-busy={starting || undefined}
                        onClick={start}
                        data-testid="reviews-launch-confirm-start"
                    >
                        {starting ? <DominoLoader /> : null}
                        {dirty ? t("reviews.launch.confirm.stashAndLaunch") : t("reviews.launch.confirm.launch")}
                    </MoltenButton>
                </>
            }
        >
            <ul className="flex flex-col gap-1.5 text-12 leading-5" data-testid="reviews-launch-confirm">
                {lines.map((line) => (
                    <li
                        key={line.key}
                        className={cn(
                            line.tone === "warning"
                                ? "text-warning"
                                : line.tone === "muted"
                                  ? "text-muted"
                                  : "text-secondary"
                        )}
                        data-line={line.key}
                    >
                        {line.text}
                    </li>
                ))}
            </ul>
            {dirty ? (
                <Callout tone="warning" plain data-testid="reviews-launch-dirty">
                    <div className="flex flex-col gap-1.5">
                        <p className="text-12 leading-5 text-warning">
                            {t("reviews.launch.confirm.dirty", { count: plan.dirtycount })}
                        </p>
                        <ul className="max-h-28 overflow-auto font-mono text-11 text-secondary">
                            {plan.dirty.map((file) => (
                                <li key={file}>{file}</li>
                            ))}
                        </ul>
                        <p className="text-11 leading-4 text-muted">{t("reviews.launch.confirm.dirtyStash")}</p>
                    </div>
                </Callout>
            ) : null}
            {error != null ? (
                <p className="text-12 text-danger" role="alert" data-testid="reviews-launch-confirm-error">
                    {word(error)}
                </p>
            ) : null}
        </DialogFrame>
    );
}

function LaunchRecipeDialog({
    dir,
    answer,
    launching,
    onCancel,
    onSaved,
}: {
    dir: string;
    answer: LaunchRecipeAnswer;
    launching: boolean;
    onCancel: () => void;
    onSaved: (answer: LaunchRecipeAnswer) => void;
}) {
    const t = useT();
    const word = useWordPhrase();
    const [recipe, setRecipe] = useState<LaunchRecipe>(() => launchRecipeDraft(answer));
    const [portTexts, setPortTexts] = useState<string[]>(() =>
        recipe.servers.map((s) => (s.port ? String(s.port) : ""))
    );
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<Phrase>(null);
    const [problemShown, setProblemShown] = useState(false);
    const withPorts: LaunchRecipe = {
        ...recipe,
        servers: recipe.servers.map((s, i) => ({ ...s, port: parsePort(portTexts[i] ?? "") })),
    };
    const problem = launchRecipeProblem(t, withPorts);
    const shownError = error != null ? word(error) : problemShown ? problem : "";
    const source = answer?.saved
        ? t("reviews.launch.recipe.fromSaved")
        : answer?.proposalfrom === "project"
          ? t("reviews.launch.recipe.fromProject")
          : answer?.proposalfrom === "detected"
            ? t("reviews.launch.recipe.fromDetected")
            : t("reviews.launch.recipe.fromNothing");
    const setStep = (i: number, change: Partial<LaunchRecipe["prepare"][number]>) =>
        setRecipe({ ...recipe, prepare: recipe.prepare.map((s, j) => (j === i ? { ...s, ...change } : s)) });
    const setServer = (i: number, change: Partial<LaunchRecipe["servers"][number]>) =>
        setRecipe({ ...recipe, servers: recipe.servers.map((s, j) => (j === i ? { ...s, ...change } : s)) });
    const save = () => {
        if (saving) {
            return;
        }
        if (problem) {
            setError(null);
            setProblemShown(true);
            return;
        }
        setSaving(true);
        setError(null);
        setProblemShown(false);
        fireAndForget(async () => {
            try {
                onSaved(await LaunchModel.getInstance().saveRecipe(dir, withPorts));
            } catch (e) {
                setError(errorPhrase(e));
            } finally {
                setSaving(false);
            }
        });
    };
    return (
        <DialogFrame
            role="reviews-launch-recipe"
            title={t("reviews.launch.recipe.title")}
            subtitle={source}
            subtitleWraps
            widthClass="w-[680px]"
            onEscape={onCancel}
            buttons={
                <>
                    <MoltenButton
                        variant="secondary"
                        type="button"
                        className="flex shrink-0 items-center gap-1.5 px-2 py-1"
                        onClick={onCancel}
                        data-testid="reviews-launch-recipe-cancel"
                    >
                        {t("common.cancel")}
                    </MoltenButton>
                    <MoltenButton
                        variant="primary"
                        type="button"
                        className="flex items-center gap-1.5 rounded-4 py-1"
                        aria-busy={saving || undefined}
                        onClick={save}
                        data-testid="reviews-launch-recipe-save"
                    >
                        {saving ? <DominoLoader /> : null}
                        {launching ? t("reviews.launch.recipe.saveContinue") : t("common.save")}
                    </MoltenButton>
                </>
            }
        >
            <div className="flex flex-col gap-3 text-12" data-testid="reviews-launch-recipe-form">
                <p className="text-11 leading-4 text-muted">{t("reviews.launch.recipe.intro")}</p>
                <fieldset className="flex flex-col gap-1" data-testid="reviews-launch-recipe-kind">
                    <legend className="mb-1 font-semibold">{t("reviews.launch.recipe.kind")}</legend>
                    {(["web", "app"] as const).map((kind) => (
                        <label key={kind} className="flex cursor-pointer items-start gap-2">
                            <input
                                type="radio"
                                name="reviews-launch-recipe-kind"
                                className="mt-1 cursor-pointer"
                                checked={recipe.kind === kind}
                                onChange={() => setRecipe({ ...recipe, kind })}
                                data-kind={kind}
                            />
                            <span>
                                {kind === "web"
                                    ? t("reviews.launch.recipe.kindWeb")
                                    : t("reviews.launch.recipe.kindApp")}
                            </span>
                        </label>
                    ))}
                </fieldset>
                <fieldset className="flex flex-col gap-1">
                    <legend className="mb-1 font-semibold">{t("reviews.launch.recipe.where")}</legend>
                    {(["main", "worktree"] as const).map((where) => (
                        <label key={where} className="flex cursor-pointer items-start gap-2">
                            <input
                                type="radio"
                                className="mt-1 cursor-pointer"
                                checked={(recipe.where || "main") === where}
                                onChange={() => setRecipe({ ...recipe, where })}
                            />
                            <span>
                                {where === "main"
                                    ? t("reviews.launch.recipe.whereMain")
                                    : t("reviews.launch.recipe.whereWorktree")}
                            </span>
                        </label>
                    ))}
                </fieldset>
                <section className="flex flex-col gap-1.5">
                    <h3 className="font-semibold">{t("reviews.launch.recipe.prepare")}</h3>
                    <p className="text-11 text-muted">{t("reviews.launch.recipe.prepareHint")}</p>
                    {recipe.prepare.map((step, i) => (
                        <div key={i} className="flex items-center gap-1.5" data-testid="reviews-launch-recipe-step">
                            <TextField
                                className="w-28"
                                value={step.id}
                                placeholder={t("reviews.launch.recipe.name")}
                                aria-label={t("reviews.launch.recipe.name")}
                                onChange={(e) => setStep(i, { id: e.target.value })}
                            />
                            <TextField
                                mono
                                className="flex-1"
                                value={step.run}
                                placeholder={t("reviews.launch.recipe.command")}
                                aria-label={t("reviews.launch.recipe.command")}
                                onChange={(e) => setStep(i, { run: e.target.value })}
                            />
                            <TextField
                                mono
                                className="w-28"
                                value={step.cwd ?? ""}
                                placeholder={t("reviews.launch.recipe.folder")}
                                aria-label={t("reviews.launch.recipe.folder")}
                                onChange={(e) => setStep(i, { cwd: e.target.value })}
                            />
                            <RemoveButton
                                onClick={() =>
                                    setRecipe({ ...recipe, prepare: recipe.prepare.filter((_, j) => j !== i) })
                                }
                            />
                        </div>
                    ))}
                    <MoltenButton
                        variant="secondary"
                        size="sm"
                        type="button"
                        className="flex w-fit shrink-0 items-center gap-1 px-1.5 leading-4"
                        onClick={() => setRecipe({ ...recipe, prepare: [...recipe.prepare, { id: "", run: "" }] })}
                    >
                        <i className="fa fa-solid fa-plus text-10" aria-hidden />
                        {t("reviews.launch.recipe.addStep")}
                    </MoltenButton>
                </section>
                <section className="flex flex-col gap-1.5">
                    <h3 className="font-semibold">{t("reviews.launch.recipe.servers")}</h3>
                    <p className="text-11 text-muted">{t("reviews.launch.recipe.serversHint")}</p>
                    {recipe.servers.map((server, i) => (
                        <div key={i} className="flex items-center gap-1.5" data-testid="reviews-launch-recipe-server">
                            <TextField
                                className="w-24"
                                value={server.id}
                                placeholder={t("reviews.launch.recipe.name")}
                                aria-label={t("reviews.launch.recipe.name")}
                                onChange={(e) => setServer(i, { id: e.target.value })}
                            />
                            <TextField
                                mono
                                className="flex-1"
                                value={server.run}
                                placeholder={t("reviews.launch.recipe.command")}
                                aria-label={t("reviews.launch.recipe.command")}
                                onChange={(e) => setServer(i, { run: e.target.value })}
                            />
                            <TextField
                                mono
                                className="w-24"
                                value={server.cwd ?? ""}
                                placeholder={t("reviews.launch.recipe.folder")}
                                aria-label={t("reviews.launch.recipe.folder")}
                                onChange={(e) => setServer(i, { cwd: e.target.value })}
                            />
                            <TextField
                                mono
                                className="w-16"
                                inputMode="numeric"
                                value={portTexts[i] ?? ""}
                                placeholder={t("reviews.launch.recipe.port")}
                                aria-label={t("reviews.launch.recipe.port")}
                                onChange={(e) => {
                                    const next = [...portTexts];
                                    next[i] = e.target.value;
                                    setPortTexts(next);
                                }}
                            />
                            <RemoveButton
                                onClick={() => {
                                    setRecipe({ ...recipe, servers: recipe.servers.filter((_, j) => j !== i) });
                                    setPortTexts(portTexts.filter((_, j) => j !== i));
                                }}
                            />
                        </div>
                    ))}
                    <MoltenButton
                        variant="secondary"
                        size="sm"
                        type="button"
                        className="flex w-fit shrink-0 items-center gap-1 px-1.5 leading-4"
                        onClick={() => {
                            setRecipe({ ...recipe, servers: [...recipe.servers, { id: "", run: "" }] });
                            setPortTexts([...portTexts, ""]);
                        }}
                    >
                        <i className="fa fa-solid fa-plus text-10" aria-hidden />
                        {t("reviews.launch.recipe.addServer")}
                    </MoltenButton>
                </section>
                {recipe.kind === "app" ? (
                    <p className="text-11 leading-4 text-muted" data-testid="reviews-launch-recipe-app">
                        {t("reviews.launch.recipe.appHint", { variable: "$MOLTEN_LAUNCH_APP_DIR" })}
                    </p>
                ) : (
                    <label className="flex flex-col gap-1">
                        <span className="font-semibold">{t("reviews.launch.recipe.url")}</span>
                        <TextField
                            mono
                            value={recipe.url ?? ""}
                            placeholder="http://localhost:5173"
                            onChange={(e) => setRecipe({ ...recipe, url: e.target.value })}
                            data-testid="reviews-launch-recipe-url"
                        />
                        <span className="text-11 text-muted">{t("reviews.launch.recipe.urlHint")}</span>
                    </label>
                )}
                {shownError ? (
                    <p className="text-danger" role="alert" data-testid="reviews-launch-recipe-error">
                        {shownError}
                    </p>
                ) : null}
            </div>
        </DialogFrame>
    );
}

function RemoveButton({ onClick }: { onClick: () => void }) {
    const t = useT();
    return (
        <MoltenButton
            variant="icon"
            type="button"
            onClick={onClick}
            className="rounded-4"
            aria-label={t("reviews.launch.recipe.remove")}
            data-tip={t("reviews.launch.recipe.remove")}
        >
            <i className="fa fa-solid fa-xmark text-11" aria-hidden />
        </MoltenButton>
    );
}
