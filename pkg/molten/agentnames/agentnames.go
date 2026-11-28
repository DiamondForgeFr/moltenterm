// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Package agentnames gives every agent session running in a pane a first name, unique among the active agents of the
// whole app (FR-CONT-014, DS-CONT-028), so the developer can tell three Claude Code sessions of one tab apart. An owner
// is whatever holds the name (wavesrv uses the pane's block id); the agent creator (#552) can later give chosen names
// to its own owners through the same allocator.
package agentnames

import (
	"fmt"
	"math/rand/v2"
	"strings"
	"sync"
)

// Names mixes female and male first names. None of them is an agent's own name (Claude, Gemini...): "Claude" in a
// header must keep meaning Claude Code.
var Names = []string{
	"Adèle", "Agathe", "Alice", "Amélie", "Anaïs", "Anna", "Aurore", "Bérénice", "Camille", "Capucine",
	"Céleste", "Chloé", "Clara", "Clémence", "Constance", "Diane", "Éloïse", "Elsa", "Emma", "Estelle",
	"Fanny", "Flore", "Gabrielle", "Hélène", "Inès", "Irène", "Jeanne", "Joséphine", "Judith", "Juliette",
	"Léa", "Léonie", "Lina", "Louise", "Lucie", "Margaux", "Marion", "Mathilde", "Nina", "Noémie",
	"Olivia", "Pauline", "Rose", "Salomé", "Sarah", "Sophie", "Suzanne", "Valentine", "Victoire", "Zoé",
	"Adrien", "Alexis", "Antoine", "Arthur", "Augustin", "Baptiste", "Basile", "Benoît", "Bruno", "Clément",
	"Damien", "Édouard", "Émile", "Étienne", "Félix", "Gaspard", "Hugo", "Jérôme", "Jules", "Julien",
	"Léon", "Louis", "Lucas", "Marc", "Martin", "Mathis", "Maxime", "Nathan", "Noé", "Olivier",
	"Oscar", "Paul", "Pierre", "Raphaël", "Rémi", "Romain", "Samuel", "Simon", "Théo", "Thomas",
	"Tristan", "Valentin", "Victor", "Vincent", "Yann",
}

type Allocator struct {
	lock  sync.Mutex
	names []string
	// active: the owner of each name in use, by its key (nameKey).
	active map[string]string
	// held: the name each owner holds now.
	held map[string]string
	// remembered: the last name each owner held, offered to it again while it is free (a session resumed in the same
	// pane keeps its name). It is the owner's identity (#2626): no draw and no project lock gives it to another owner
	// while another name is free. rememberedAt: when the owner last held it, as the store kept it (PreferAt).
	remembered   map[string]string
	rememberedAt map[string]int64
	// drawn: the owners whose held name was drawn while they remembered none, the new agents: the only ones a project's
	// lock names (Settle, #2626).
	drawn map[string]bool
	// lost: the name an owner remembered and lost to an owner that held it later, until its next name is given (Lost).
	lost map[string]string
	// locks: the names reserved for a project, in the order they were locked (locks.go).
	locks []Lock
	// intn draws in [0, n); replaced in tests.
	intn func(n int) int
}

func MakeAllocator(names []string) *Allocator {
	return &Allocator{
		names:        names,
		active:       map[string]string{},
		held:         map[string]string{},
		remembered:   map[string]string{},
		rememberedAt: map[string]int64{},
		drawn:        map[string]bool{},
		lost:         map[string]string{},
		intn:         rand.IntN,
	}
}

func nameKey(name string) string {
	return strings.ToLower(strings.TrimSpace(name))
}

// Take gives the owner a name: the one it holds, else the one it last held when no one else holds it, else a free name
// drawn at random that no other owner remembers, else (every such name in use) a name with the lowest free numbered
// suffix ("Alice 2"). fresh: the name is not the one the owner last held (the caller may want to remember it
// elsewhere). A name locked for a project is never given here, drawn or remembered: Take does not know the owner's
// project, Settle moves it to the project's own names once it does (#2324). An owner whose remembered name is locked
// keeps remembering it meanwhile, so Settle gives it back in its project (#2626).
func (a *Allocator) Take(owner string) (name string, fresh bool) {
	a.lock.Lock()
	defer a.lock.Unlock()
	if cur, ok := a.held[owner]; ok {
		return cur, false
	}
	last := a.remembered[owner]
	lastFree := last != "" && a.active[nameKey(last)] == ""
	if lastFree && a.lockedForLocked(last) == "" {
		a.holdLocked(owner, last)
		return last, false
	}
	if last != "" && !lastFree {
		a.lost[owner] = last
	}
	name = a.drawLocked(owner)
	a.active[nameKey(name)] = owner
	a.held[owner] = name
	if !lastFree {
		a.remembered[owner] = name
	}
	a.drawn[owner] = last == ""
	return name, true
}

func (a *Allocator) holdLocked(owner string, name string) {
	a.active[nameKey(name)] = owner
	a.held[owner] = name
	a.remembered[owner] = name
}

// reservedLocked is the names other owners remember, by key: theirs to get back.
func (a *Allocator) reservedLocked(owner string) map[string]bool {
	rtn := map[string]bool{}
	for o, n := range a.remembered {
		if o != owner {
			rtn[nameKey(n)] = true
		}
	}
	return rtn
}

func (a *Allocator) drawLocked(owner string) string {
	reserved := a.reservedLocked(owner)
	free := make([]string, 0, len(a.names))
	for _, n := range a.names {
		if a.active[nameKey(n)] == "" && a.lockedForLocked(n) == "" && !reserved[nameKey(n)] {
			free = append(free, n)
		}
	}
	if len(free) > 0 {
		return free[a.intn(len(free))]
	}
	if len(a.names) == 0 {
		return a.suffixedLocked("Agent", reserved)
	}
	return a.suffixedLocked(a.names[a.intn(len(a.names))], reserved)
}

func (a *Allocator) suffixedLocked(base string, reserved map[string]bool) string {
	for i := 2; ; i++ {
		name := fmt.Sprintf("%s %d", base, i)
		if a.active[nameKey(name)] == "" && !reserved[nameKey(name)] {
			return name
		}
	}
}

// Release frees the owner's name (its session ended); the owner still gets it back first while it stays free.
func (a *Allocator) Release(owner string) {
	a.lock.Lock()
	defer a.lock.Unlock()
	name, ok := a.held[owner]
	if !ok {
		return
	}
	delete(a.held, owner)
	if a.active[nameKey(name)] == owner {
		delete(a.active, nameKey(name))
	}
}

// Forget frees the owner's name and drops its memory (its pane closed).
func (a *Allocator) Forget(owner string) {
	a.Release(owner)
	a.lock.Lock()
	defer a.lock.Unlock()
	delete(a.remembered, owner)
	delete(a.rememberedAt, owner)
	delete(a.drawn, owner)
	delete(a.lost, owner)
}

// Prefer remembers a name the owner held before, unless it already holds one (PreferAt, with no time).
func (a *Allocator) Prefer(owner string, name string) {
	a.PreferAt(owner, name, 0)
}

// PreferAt remembers a name the owner held before (read back after a restart, at: when it last held it), unless it
// already holds one. A name is one owner's (#2626): an owner holding it keeps it, else the one that held it last (the
// lower owner on a tie, so the order names are read in does not matter). The owner that loses it gets a new name, and
// Lost tells it once.
func (a *Allocator) PreferAt(owner string, name string, at int64) {
	name = strings.TrimSpace(name)
	if owner == "" || name == "" {
		return
	}
	a.lock.Lock()
	defer a.lock.Unlock()
	if _, ok := a.held[owner]; ok {
		return
	}
	key := nameKey(name)
	if holder := a.active[key]; holder != "" && holder != owner {
		a.loseLocked(owner, name)
		return
	}
	for o, n := range a.remembered {
		if o == owner || nameKey(n) != key {
			continue
		}
		otherAt := a.rememberedAt[o]
		if otherAt > at || (otherAt == at && o < owner) {
			a.loseLocked(owner, name)
			return
		}
		a.loseLocked(o, n)
	}
	delete(a.lost, owner)
	a.remembered[owner] = name
	a.rememberedAt[owner] = at
}

func (a *Allocator) loseLocked(owner string, name string) {
	if nameKey(a.remembered[owner]) == nameKey(name) {
		delete(a.remembered, owner)
		delete(a.rememberedAt, owner)
	}
	a.lost[owner] = name
}

// Lost is the name the owner remembered and lost to another owner, once: "" when it lost none or was told already. The
// caller tells the developer, so a name never changes silently.
func (a *Allocator) Lost(owner string) string {
	a.lock.Lock()
	defer a.lock.Unlock()
	name := a.lost[owner]
	delete(a.lost, owner)
	return name
}

// Owner tells who holds a name now (case-insensitive).
func (a *Allocator) Owner(name string) (string, bool) {
	a.lock.Lock()
	defer a.lock.Unlock()
	owner, ok := a.active[nameKey(name)]
	return owner, ok
}

// Held is the owner's name now, "" when it holds none.
func (a *Allocator) Held(owner string) string {
	a.lock.Lock()
	defer a.lock.Unlock()
	return a.held[owner]
}
