// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from "fs";
import { join } from "path";
import { describe, expect, it } from "vitest";
import { HiddenWebglReleaseMs } from "./term-visibility";
import {
    ChromiumWebglContextLimit,
    loseWebglContext,
    TermWebglContexts,
    TermWebglGate,
    TermWebglHost,
    WebglContextBudget,
    WebglContextCap,
    WebglContextReserve,
} from "./term-webgl";

// What the GPU of a renderer is asked: the contexts alive now and the most there ever were together.
class FakeGpu {
    live = 0;
    peak = 0;

    make() {
        this.live++;
        this.peak = Math.max(this.peak, this.live);
    }

    free() {
        this.live--;
    }
}

// A budget whose offers run when the test says so, as the microtask does between two calls of the app.
class FakeRenderer {
    gpu = new FakeGpu();
    queue: (() => void)[] = [];
    budget: WebglContextBudget;
    terms: FakeTerm[] = [];

    constructor(cap: number = WebglContextCap) {
        this.budget = new WebglContextBudget(cap, (fn) => this.queue.push(fn));
    }

    term(opts: FakeTermOptions = {}): FakeTerm {
        const t = new FakeTerm(this, `t${this.terms.length}`, opts);
        this.terms.push(t);
        return t;
    }

    flush() {
        while (this.queue.length > 0) {
            this.queue.shift()();
        }
    }
}

type FakeTermOptions = { wanted?: boolean; supported?: boolean; documentVisible?: boolean; offCarpet?: boolean };

// A terminal: what the host of termwrap.ts answers, and the timers it asked for. Nothing runs by itself.
class FakeTerm {
    renderer: FakeRenderer;
    documentVisible: boolean;
    offCarpet = false;
    disposed = false;
    supported: boolean;
    budgetEnabled = true;
    context = false;
    contextAtFirstFit = false;
    failLoad = false;
    loads = 0;
    unloads = 0;
    grants = 0;
    log: string[] = [];
    timers: { fn: () => void; ms: number; live: boolean }[] = [];
    gate: TermWebglGate;

    constructor(renderer: FakeRenderer, id: string, opts: FakeTermOptions) {
        this.renderer = renderer;
        this.supported = opts.supported ?? true;
        this.documentVisible = opts.documentVisible ?? true;
        const host: TermWebglHost = {
            supported: () => this.supported,
            budgetEnabled: () => this.budgetEnabled,
            documentVisible: () => this.documentVisible,
            offCarpet: () => this.offCarpet,
            disposed: () => this.disposed,
            loaded: () => this.context,
            load: () => {
                if (this.failLoad) {
                    return false;
                }
                this.context = true;
                this.loads++;
                this.renderer.gpu.make();
                this.log.push("load");
                return true;
            },
            unload: () => {
                this.context = false;
                this.unloads++;
                this.renderer.gpu.free();
                this.log.push("unload");
            },
            granted: () => {
                this.grants++;
            },
            later: (fn, ms) => {
                const timer = { fn, ms, live: true };
                this.timers.push(timer);
                return () => {
                    timer.live = false;
                };
            },
        };
        this.offCarpet = opts.offCarpet ?? false;
        // What termwrap.ts does as it is made: a context for the first fit, then what the screen says.
        this.gate = new TermWebglGate(host, renderer.budget, id, opts.wanted ?? true);
        this.gate.begin();
        this.contextAtFirstFit = this.context;
        this.gate.sync();
        this.gate.documentChanged();
    }

    setOffCarpet(off: boolean) {
        this.offCarpet = off;
        this.gate.sync();
    }

    // termwrap.ts: the document's visibilitychange, then the repaint of a shown terminal.
    setDocumentVisible(visible: boolean) {
        this.documentVisible = visible;
        this.gate.documentChanged();
        if (visible) {
            this.log.push("repaint");
        }
    }

    // The timers of the terminal that are still wanted, run now.
    runTimers() {
        for (const timer of this.timers) {
            if (timer.live) {
                timer.live = false;
                timer.fn();
            }
        }
    }

    liveTimers(): number {
        return this.timers.filter((t) => t.live).length;
    }

    dispose() {
        this.disposed = true;
        if (this.context) {
            this.context = false;
            this.renderer.gpu.free();
        }
        this.gate.dispose();
    }
}

describe("a terminal off screen holds no WebGL context, and gets one back when shown (#2851)", () => {
    it("holds one while on screen", () => {
        const r = new FakeRenderer();
        const t = r.term();
        expect(t.context).toBe(true);
        expect(r.gpu.live).toBe(1);
        expect(r.budget.held()).toBe(1);
    });

    it("gives it back off the carpet, and makes one again back on it", () => {
        const r = new FakeRenderer();
        const t = r.term();
        t.setOffCarpet(true);
        expect(t.context).toBe(false);
        expect(r.gpu.live).toBe(0);
        expect(r.budget.held()).toBe(0);
        t.setOffCarpet(false);
        expect(t.context).toBe(true);
        expect(r.gpu.live).toBe(1);
        expect(t.loads).toBe(2);
        expect(t.unloads).toBe(1);
    });

    it("keeps the context of a document hidden for a moment, and gives it back after HiddenWebglReleaseMs", () => {
        const r = new FakeRenderer();
        const t = r.term();
        t.setDocumentVisible(false);
        expect(t.context).toBe(true);
        expect(t.liveTimers()).toBe(1);
        expect(t.timers[t.timers.length - 1].ms).toBe(HiddenWebglReleaseMs);
        t.runTimers();
        expect(t.context).toBe(false);
        expect(r.gpu.live).toBe(0);
    });

    it("makes the context again as the document is shown, before the repaint", () => {
        const r = new FakeRenderer();
        const t = r.term();
        t.setDocumentVisible(false);
        t.runTimers();
        t.log = [];
        t.setDocumentVisible(true);
        expect(t.context).toBe(true);
        expect(t.log).toEqual(["load", "repaint"]);
    });

    it("does not rebuild a renderer for a quick switch back and forth", () => {
        const r = new FakeRenderer();
        const t = r.term();
        t.setDocumentVisible(false);
        t.setDocumentVisible(true);
        expect(t.liveTimers()).toBe(0);
        t.runTimers();
        expect(t.loads).toBe(1);
        expect(t.unloads).toBe(0);
    });

    it("stays without a context while the document is hidden for long, whatever the carpet does", () => {
        const r = new FakeRenderer();
        const t = r.term();
        t.setOffCarpet(true);
        t.setDocumentVisible(false);
        t.runTimers();
        t.setOffCarpet(false);
        expect(t.context).toBe(false);
        t.setDocumentVisible(true);
        expect(t.context).toBe(true);
    });

    it("gives its context back too when its view was born hidden, and has one again as it is shown", () => {
        const r = new FakeRenderer();
        const t = r.term({ documentVisible: false });
        expect(t.loads).toBe(1);
        expect(t.liveTimers()).toBe(1);
        t.runTimers();
        expect(t.context).toBe(false);
        expect(r.gpu.live).toBe(0);
        t.setDocumentVisible(true);
        expect(t.context).toBe(true);
        expect(t.loads).toBe(2);
    });

    it("measures its first fit with the WebGL cells even when made off the carpet, then lets go", () => {
        const r = new FakeRenderer();
        const t = r.term({ offCarpet: true });
        expect(t.contextAtFirstFit).toBe(true);
        expect(t.context).toBe(false);
        expect(t.unloads).toBe(1);
        expect(r.gpu.live).toBe(0);
        t.setOffCarpet(false);
        expect(t.context).toBe(true);
    });

    it("keeps its context off screen with the setting tabviewbudget at false, as before", () => {
        const r = new FakeRenderer();
        const t = r.term();
        t.budgetEnabled = false;
        t.setOffCarpet(true);
        t.setDocumentVisible(false);
        t.runTimers();
        expect(t.context).toBe(true);
        expect(t.unloads).toBe(0);
    });

    it("never makes one for a terminal that does not want WebGL or whose renderer has none", () => {
        const r = new FakeRenderer();
        const unwanted = r.term({ wanted: false });
        const unsupported = r.term({ supported: false });
        for (const t of [unwanted, unsupported]) {
            t.setOffCarpet(true);
            t.setOffCarpet(false);
            t.setDocumentVisible(false);
            t.runTimers();
            t.setDocumentVisible(true);
            expect(t.loads).toBe(0);
        }
        expect(r.gpu.peak).toBe(0);
        expect(r.budget.held()).toBe(0);
    });

    it("follows what the terminal asks for: the toggle drops the context, asking again makes one", () => {
        const r = new FakeRenderer();
        const t = r.term();
        t.gate.setWanted(false);
        expect(t.context).toBe(false);
        t.gate.setWanted(true);
        expect(t.context).toBe(true);
        t.setOffCarpet(true);
        t.gate.setWanted(true);
        expect(t.context).toBe(false);
    });

    it("tries again at the next show when no context could be made, and frees its place", () => {
        const r = new FakeRenderer();
        const t = r.term();
        t.setOffCarpet(true);
        t.failLoad = true;
        t.setOffCarpet(false);
        expect(t.context).toBe(false);
        expect(r.budget.held()).toBe(0);
        t.failLoad = false;
        t.setOffCarpet(true);
        t.setOffCarpet(false);
        expect(t.context).toBe(true);
        expect(r.budget.held()).toBe(1);
    });

    it("makes a new context after a loss while on screen", () => {
        const r = new FakeRenderer();
        const t = r.term();
        t.gate.reload();
        expect(t.context).toBe(true);
        expect(t.loads).toBe(2);
        expect(t.unloads).toBe(1);
        expect(r.gpu.live).toBe(1);
        expect(r.budget.held()).toBe(1);
    });

    it("makes none after a loss that arrives as the terminal leaves the screen", () => {
        const r = new FakeRenderer();
        const t = r.term();
        t.offCarpet = true;
        t.gate.reload();
        expect(t.context).toBe(false);
        expect(r.gpu.live).toBe(0);
        t.setOffCarpet(false);
        expect(t.context).toBe(true);
    });

    it("stays on the DOM renderer once it settled there, whatever the screen does", () => {
        const r = new FakeRenderer();
        const t = r.term();
        t.gate.setWanted(false);
        t.setOffCarpet(true);
        t.setOffCarpet(false);
        t.setDocumentVisible(false);
        t.runTimers();
        t.setDocumentVisible(true);
        expect(t.context).toBe(false);
        expect(r.budget.held()).toBe(0);
    });

    it("gives its place and its timer back when it is disposed, and is never loaded afterwards", () => {
        const r = new FakeRenderer();
        const t = r.term();
        t.setDocumentVisible(false);
        t.dispose();
        expect(t.liveTimers()).toBe(0);
        expect(r.budget.held()).toBe(0);
        t.gate.sync();
        t.gate.documentChanged();
        t.setOffCarpet(false);
        expect(t.loads).toBe(1);
        expect(r.gpu.live).toBe(0);
    });
});

describe("no more than N contexts per renderer (#2851)", () => {
    it("states N: 12, which leaves 4 of Chromium's 16 contexts to the rest of the renderer", () => {
        expect(ChromiumWebglContextLimit).toBe(16);
        expect(WebglContextReserve).toBe(4);
        expect(WebglContextCap).toBe(12);
        expect(TermWebglContexts.cap).toBe(WebglContextCap);
        expect(WebglContextCap + WebglContextReserve).toBeLessThanOrEqual(ChromiumWebglContextLimit);
    });

    it("never holds more than N contexts, however many terminals are on screen", () => {
        const r = new FakeRenderer();
        const terms = Array.from({ length: WebglContextCap + 5 }, () => r.term());
        expect(r.gpu.peak).toBe(WebglContextCap);
        expect(r.gpu.live).toBe(WebglContextCap);
        expect(terms.filter((t) => t.context)).toHaveLength(WebglContextCap);
        expect(r.budget.waiting.size).toBe(5);
    });

    it("gives a context that frees up to the terminal that has waited the longest, once the call has returned", () => {
        const r = new FakeRenderer(2);
        const [a, b, c, d] = [r.term(), r.term(), r.term(), r.term()];
        expect([a.context, b.context, c.context, d.context]).toEqual([true, true, false, false]);
        a.setOffCarpet(true);
        expect(c.context).toBe(false);
        r.flush();
        expect(c.context).toBe(true);
        expect(c.grants).toBe(1);
        expect(d.context).toBe(false);
        b.setOffCarpet(true);
        r.flush();
        expect(d.context).toBe(true);
        expect(r.gpu.peak).toBe(2);
    });

    it("does not give a context to a terminal that leaves the screen in the same batch as the one that frees it", () => {
        const r = new FakeRenderer(1);
        const [a, b] = [r.term(), r.term()];
        expect(b.context).toBe(false);
        a.setOffCarpet(true);
        b.offCarpet = true;
        b.gate.sync();
        r.flush();
        expect(b.loads).toBe(0);
        expect(r.gpu.live).toBe(0);
        expect(r.budget.waiting.size).toBe(0);
    });

    it("drops a terminal from the queue when it leaves the screen or is disposed while waiting", () => {
        const r = new FakeRenderer(1);
        const [a, b, c] = [r.term(), r.term(), r.term()];
        expect(r.budget.waiting.size).toBe(2);
        b.setOffCarpet(true);
        expect(r.budget.waiting.size).toBe(1);
        c.dispose();
        expect(r.budget.waiting.size).toBe(0);
        a.setOffCarpet(true);
        r.flush();
        expect(r.gpu.live).toBe(0);
    });

    it("lets a terminal that asks twice hold one place, and a stranger's release take none", () => {
        const budget = new WebglContextBudget(1, (fn) => fn());
        expect(budget.acquire("a", () => {})).toBe(true);
        expect(budget.acquire("a", () => {})).toBe(true);
        expect(budget.held()).toBe(1);
        expect(budget.acquire("b", () => {})).toBe(false);
        budget.release("zz");
        expect(budget.held()).toBe(1);
    });

    it("keeps the cap through a window that scrolls: 40 terminals, a carpet of 5 on screen at a time", () => {
        const r = new FakeRenderer();
        const terms = Array.from({ length: 40 }, () => r.term());
        for (const t of terms) {
            t.setOffCarpet(true);
        }
        r.flush();
        expect(r.gpu.live).toBe(0);
        for (let start = 0; start < 40; start += 5) {
            for (const [i, t] of terms.entries()) {
                t.setOffCarpet(i < start || i >= start + 5);
            }
            r.flush();
            expect(r.gpu.live).toBe(5);
            expect(terms.slice(start, start + 5).every((t) => t.context)).toBe(true);
        }
        expect(r.gpu.peak).toBeLessThanOrEqual(WebglContextCap);
    });
});

describe("giving the context back", () => {
    it("loses the context of the renderer on purpose, as xterm's disposal leaves it for the collector", () => {
        let lost = 0;
        const gl = {
            getExtension: (name: string) => (name === "WEBGL_lose_context" ? { loseContext: () => lost++ } : null),
        };
        loseWebglContext({ _renderer: { _gl: gl } });
        expect(lost).toBe(1);
    });

    it("copes with an addon that is missing, has no renderer, or whose context is gone", () => {
        loseWebglContext(null);
        loseWebglContext(undefined);
        loseWebglContext({});
        loseWebglContext({ _renderer: { _gl: { getExtension: () => null } } });
        loseWebglContext({
            _renderer: {
                _gl: {
                    getExtension: () => {
                        throw new Error("lost");
                    },
                },
            },
        });
    });
});

// The paths that show or hide a terminal end in the gate: these lines make the cases above the app's behaviour.
describe("termwrap holds its WebGL context through the gate (#2851)", () => {
    const root = join(__dirname, "..", "..", "..");
    const termwrap = readFileSync(join(root, "frontend/app/view/term/termwrap.ts"), "utf8");

    it("makes the WebGL renderer in one place, the gate's load, and gives the context back where it drops it", () => {
        expect(termwrap.match(/new WebglAddon\(/g)).toHaveLength(1);
        expect(termwrap).toContain("new TermWebglGate(");
        expect(termwrap).toContain("TermWebglContexts,");
        expect(termwrap).toMatch(/loadWebglAddon\(\): boolean \{\s*\n\s*const addon = new WebglAddon\(\);/);
        expect(termwrap).toMatch(/addon\.dispose\(\);\s*\n\s*loseWebglContext\(addon\);/);
        expect(termwrap).toMatch(/this\.terminal\.dispose\(\);\s*\n\s*loseWebglContext\(webglAddon\);/);
    });

    it("sets the renderer by what the screen says: the document, the carpet, the loss, the toggle", () => {
        expect(termwrap).toMatch(/handleVisibilityChange\(\) \{\s*\n\s*this\.webglGate\.documentChanged\(\);/);
        expect(termwrap).toMatch(
            /globalStore\.sub\(offCarpet, \(\) => \{\s*\n\s*this\.webglGate\.sync\(\);[^\n]*\n\s*if \(!globalStore\.get\(offCarpet\)\) \{\s*\n\s*this\.handleShownAgain\(\);/
        );
        expect(termwrap).toContain("this.webglGate.begin();");
        expect(termwrap).toMatch(/this\.handleResize\(\);\s*\n\s*this\.webglGate\.sync\(\);/);
        expect(termwrap).toContain("this.webglGate.reload();");
        expect(termwrap).toContain("this.webglGate.setWanted(false);");
        expect(termwrap).toMatch(
            /setTermRenderer\(renderer: "webgl" \| "dom"\) \{\s*\n\s*this\.webglGate\.setWanted\(/
        );
        expect(termwrap).toContain("this.webglGate.dispose();");
    });

    it("the probe that tests for WebGL does not hold a context of its own", () => {
        expect(termwrap).toMatch(/getContext\("webgl2"\);[\s\S]{0,400}loseContext\(\)/);
    });
});
