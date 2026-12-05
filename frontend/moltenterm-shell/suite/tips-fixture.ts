// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Just enough of an element for the tips' tests, which run without a DOM: attributes, a parent, its text, the room its
// text has and the attribute selectors it asks for.
export class FakeNode {
    parent: FakeNode = null;
    kids: FakeNode[] = [];
    constructor(
        public attrs: Record<string, string> = {},
        public text = "",
        // What the box holds and what it shows: a text cut by an ellipsis or a line count holds more than it shows.
        public box = { scrollWidth: 100, clientWidth: 100, scrollHeight: 20, clientHeight: 20 },
        public srOnly = false
    ) {}
    add(kid: FakeNode): FakeNode {
        kid.parent = this;
        this.kids.push(kid);
        return kid;
    }
    get scrollWidth() {
        return this.box.scrollWidth;
    }
    get clientWidth() {
        return this.box.clientWidth;
    }
    get scrollHeight() {
        return this.box.scrollHeight;
    }
    get clientHeight() {
        return this.box.clientHeight;
    }
    get parentElement() {
        return this.parent;
    }
    get textContent(): string {
        return this.text + this.kids.map((k) => k.textContent).join("");
    }
    getAttribute(name: string): string {
        return this.attrs[name] ?? null;
    }
    setAttribute(name: string, value: string) {
        this.attrs[name] = value;
    }
    removeAttribute(name: string) {
        delete this.attrs[name];
    }
    contains(other: FakeNode): boolean {
        for (let el = other; el != null; el = el.parent) {
            if (el === this) {
                return true;
            }
        }
        return false;
    }
    private all(): FakeNode[] {
        return this.kids.flatMap((k) => [k, ...k.all()]);
    }
    querySelectorAll(selector: string): FakeNode[] {
        return selector === ".sr-only" ? this.all().filter((n) => n.srOnly) : this.all();
    }
    querySelector(selector: string): FakeNode {
        return this.querySelectorAll(selector)[0] ?? null;
    }
    cloneNode(): FakeNode {
        const copy = new FakeNode({ ...this.attrs }, this.text, { ...this.box }, this.srOnly);
        this.kids.forEach((k) => copy.add(k.cloneNode()));
        return copy;
    }
    remove() {
        this.parent.kids = this.parent.kids.filter((k) => k !== this);
    }
    private matches(selector: string): boolean {
        return selector.split(",").some((part) => {
            const attr = /^\[([\w-]+)\]$/.exec(part.trim());
            return attr != null && this.attrs[attr[1]] != null;
        });
    }
    closest(selector: string): FakeNode {
        return this.matches(selector) ? this : (this.parent?.closest(selector) ?? null);
    }
}
