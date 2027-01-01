// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The agent's prompt is back on the rendered screen, and wavesrv is told (#3221): from the agent's output alone it cannot
// always tell that a menu was closed, and it refuses every message while one may be open (pkg/molten/termupdate/promptseen.go,
// which decides). The word is about now: wavesrv gives a mark, the terminal draws all it was given, the screen is read again,
// and the mark goes back with what it shows. Nothing is told of a screen that was not read whole. It types nothing.

export type PromptSeenAnswer = {
    // A menu still counts as open.
    open?: boolean;
    // What to give back once the screen was read again; none when nothing said now would end the menu, which may change.
    mark?: string;
};

export type ProofHost = {
    // Without it, nothing is ever told.
    ask: (mark: string) => Promise<PromptSeenAnswer>;
    // Whether the prompt stands on the screen now, read afresh.
    stands: () => boolean;
    // Calls back once the terminal drew all that it was given, or that it cannot.
    drawn: (run: (whole: boolean) => void) => void;
    after: (ms: number, run: () => void) => () => void;
};

// The output that wavesrv counted in its mark comes to the window meanwhile.
export const ProofAfterMs = 250;
const UnreachedMs = 3000;
// While a menu counts as open and the prompt stands, wavesrv is asked again: a turn ends, or a question is answered.
export const NotNowMs = 2000;
// The mark is another one after a key, or after a menu's words were drawn: the screen is then read again in a shorter time.
export const ShortAfterMs = 100;
export const LongRounds = 4;
// After this many rounds for nothing, each one waits twice as long as the one before, up to a bound the developer does not
// notice much. A refused message starts afresh (again).
export const QuickRounds = 20;
export const MostAfterMs = 5000;

export class PromptProof {
    host: ProofHost;
    // The prompt and the agent's state for which no menu counts as open.
    private told = "";
    // The prompt that stands, "" for none.
    private key = "";
    private round = 0;
    private asking = false;
    // The rounds that ended for nothing since the prompt came.
    private failed = 0;
    private cancel: () => void = null;

    constructor(host: ProofHost) {
        this.host = host;
    }

    // At each reading of the screen: key names the run and the agent's state while its prompt stands, "" when it does not.
    see(key: string) {
        if (key !== this.key) {
            this.stop();
            this.key = key;
        }
        if (key !== "" && key !== this.told && !this.asking && this.host.ask != null) {
            void this.tell("", this.round);
        }
    }

    // A message was refused for a menu: what was told is told again.
    again() {
        const { key } = this;
        this.stop();
        this.see(key);
    }

    stop() {
        this.round++;
        this.key = "";
        this.told = "";
        this.asking = false;
        this.failed = 0;
        this.cancel?.();
        this.cancel = null;
    }

    private later(round: number) {
        const wait = Math.min(ProofAfterMs * 2 ** (this.failed - QuickRounds), MostAfterMs);
        this.cancel = this.host.after(wait, () => void this.tell("", round));
    }

    private async tell(mark: string, round: number) {
        this.asking = true;
        let answer: PromptSeenAnswer = null;
        try {
            answer = await this.host.ask(mark);
        } catch {
            answer = null;
        }
        if (round !== this.round) {
            return;
        }
        if (answer == null) {
            this.cancel = this.host.after(UnreachedMs, () => void this.tell("", round));
            return;
        }
        if (!answer.open) {
            this.asking = false;
            this.told = this.key;
            return;
        }
        if (!answer.mark) {
            this.cancel = this.host.after(NotNowMs, () => void this.tell("", round));
            return;
        }
        if (mark !== "" && ++this.failed > QuickRounds) {
            this.later(round);
            return;
        }
        const wait = this.failed < LongRounds ? ProofAfterMs : ShortAfterMs;
        this.cancel = this.host.after(wait, () =>
            this.host.drawn((whole) => {
                if (round !== this.round) {
                    return;
                }
                if (whole && this.host.stands()) {
                    void this.tell(answer.mark, round);
                    return;
                }
                if (++this.failed > QuickRounds) {
                    this.later(round);
                    return;
                }
                void this.tell("", round);
            })
        );
    }
}
