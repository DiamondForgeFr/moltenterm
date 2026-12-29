// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build unix

package filetransfer

import (
	"context"
	"path/filepath"
	"strconv"
	"testing"
)

// Two names that differ only by case or by the Unicode form of a letter are one name on many volumes, and an entry of a
// paste never replaces what another entry of the same paste wrote (review of #2899, finding 4).

func TestTheCheckSeesNamesThatDifferByCaseOrUnicodeForm(t *testing.T) {
	t.Parallel()
	for _, pair := range [][2]string{
		{"Readme.md", "README.md"},
		{"caf\u00e9.txt", "cafe\u0301.txt"},
		{"Stra\u00dfe.txt", "STRASSE.txt"},
	} {
		t.Run(pair[0], func(t *testing.T) {
			t.Parallel()
			root := newRoot(t)
			dest := filepath.Join(root, "dest")
			mustMkdir(t, dest, 0o755)
			a := filepath.Join(root, "one", pair[0])
			b := filepath.Join(root, "two", pair[1])
			other := filepath.Join(root, "one", "other.txt")
			mustWrite(t, a, "the first", 0o644)
			mustWrite(t, b, "the second", 0o644)
			mustWrite(t, other, "another name", 0o644)

			check := Local.Check(t.Context(), CheckRequest{Srcs: []string{a, b, other}, DestDir: dest, Move: true})

			if !check.Entries[0].SameName || !check.Entries[1].SameName {
				t.Fatalf("the check did not flag %q and %q: %+v", pair[0], pair[1], check.Entries)
			}
			if check.Entries[2].SameName {
				t.Fatal("a name that is alone was flagged")
			}
		})
	}
}

func TestAnEntryNeverReplacesWhatTheSameOperationWrote(t *testing.T) {
	t.Parallel()
	root := newRoot(t)
	dest := filepath.Join(root, "dest")
	mustMkdir(t, dest, 0o755)
	var srcs []string
	for _, n := range []string{"one", "two", "three"} {
		src := filepath.Join(root, n, "notes.md")
		mustWrite(t, src, "from "+n, 0o644)
		srcs = append(srcs, src)
	}
	e := MakeEngine(OSFS())
	send := func(src string, move bool, onClash string, op string) Result {
		return e.Transfer(context.Background(), Request{Src: src, DestDir: dest, Move: move, OnClash: onClash, Op: op})
	}
	taken := filepath.Join(dest, "notes.md")

	mustDone(t, send(srcs[0], false, ClashReplace, "paste-1"))

	// the second entry of the paste has the name of the first one: replace does not settle it, whatever the move
	for _, move := range []bool{false, true} {
		for _, onClash := range []string{ClashReplace, ""} {
			res := send(srcs[1], move, onClash, "paste-1")
			mustStatus(t, res, StatusClash, CodeSameOperation)
			if res.Path != taken || res.ClashKind != KindFile {
				t.Fatalf("%+v", res)
			}
		}
	}
	if got := readFile(t, taken); got != "from one" {
		t.Fatalf("the second entry replaced the first one's work: %q", got)
	}
	if !present(srcs[1]) {
		t.Fatal("a move that was not done removed its source")
	}
	// skip is skip
	mustStatus(t, send(srcs[1], true, ClashSkip, "paste-1"), StatusSkipped, "")

	// keep both settles it, again and again
	second := send(srcs[1], true, ClashKeepBoth, "paste-1")
	mustDone(t, second)
	third := send(srcs[2], false, ClashKeepBoth, "paste-1")
	mustDone(t, third)
	if second.Dest != filepath.Join(dest, "notes (2).md") || third.Dest != filepath.Join(dest, "notes (3).md") {
		t.Fatalf("keep both wrote %q and %q", second.Dest, third.Dest)
	}
	if readFile(t, second.Dest) != "from two" || readFile(t, third.Dest) != "from three" || readFile(t, taken) != "from one" {
		t.Fatal("the three entries are not all there")
	}
	if present(srcs[1]) {
		t.Fatal("the move that was done left its source")
	}

	// the rule is about the operation: another one, or none, replaces what is there, as before
	mustDone(t, send(srcs[2], false, ClashReplace, "paste-2"))
	if got := readFile(t, taken); got != "from three" {
		t.Fatalf("another operation did not replace: %q", got)
	}
	mustDone(t, send(srcs[0], false, ClashReplace, ""))
	if got := readFile(t, taken); got != "from one" {
		t.Fatalf("a call with no operation did not replace: %q", got)
	}
}

// hinted tells whether the operation wrote a name that folds like path: the names the destination may take for the one
// that is asked, which the engine then looks at by the file each one reaches.
func hinted(o *opNames, op string, path string) bool {
	return len(o.candidates(op, path)) > 0
}

// What a volume that does not tell the cases apart holds under one name, the operation hints at under both.
func TestTheOperationHintsAtANameWhateverItsCaseOrForm(t *testing.T) {
	t.Parallel()
	ops := makeOpNames()
	ops.record("paste", "/d/Readme.md")
	ops.record("paste", "/d/caf\u00e9.txt")
	for path, want := range map[string]bool{
		"/d/Readme.md":      true,
		"/d/README.MD":      true,
		"/d/cafe\u0301.txt": true,
		"/d/other.md":       false,
		"/e/Readme.md":      false,
	} {
		if got := hinted(ops, "paste", path); got != want {
			t.Errorf("%s: %v, want %v", path, got, want)
		}
	}
	if hinted(ops, "another", "/d/Readme.md") || hinted(ops, "", "/d/Readme.md") {
		t.Fatal("another operation, or none, was given the names of this one")
	}
}

// Replace must not overwrite on a volume that tells the cases apart either, so the case is tried where it matters: two
// entries named by case only, on a volume that holds them under one name.
func TestTwoNamesThatDifferByCaseOnAVolumeThatHoldsThemUnderOneNameAreOneClash(t *testing.T) {
	t.Parallel()
	root := newRoot(t)
	mustWrite(t, filepath.Join(root, "probe"), "p", 0o644)
	if !present(filepath.Join(root, "PROBE")) {
		t.Skip("the temporary volume tells the cases apart")
	}
	dest := filepath.Join(root, "dest")
	mustMkdir(t, dest, 0o755)
	a := filepath.Join(root, "one", "Readme.md")
	b := filepath.Join(root, "two", "README.md")
	mustWrite(t, a, "the first readme", 0o644)
	mustWrite(t, b, "the second readme", 0o644)
	e := MakeEngine(OSFS())

	mustDone(t, e.Transfer(t.Context(), Request{Src: a, DestDir: dest, Move: true, OnClash: ClashReplace, Op: "paste"}))
	res := e.Transfer(t.Context(), Request{Src: b, DestDir: dest, Move: true, OnClash: ClashReplace, Op: "paste"})

	mustStatus(t, res, StatusClash, CodeSameOperation)
	if got := readFile(t, filepath.Join(dest, "README.md")); got != "the first readme" {
		t.Fatalf("the second move replaced the first one, whose source is gone: %q", got)
	}
	if !present(b) {
		t.Fatal("the second source went with a clash")
	}
}

func TestTheEngineForgetsTheOldestOperationsAndNoOther(t *testing.T) {
	t.Parallel()
	ops := makeOpNames()
	for i := 0; i < maxOps+2; i++ {
		ops.record("paste-"+strconv.Itoa(i), "/d/file")
	}
	if hinted(ops, "paste-0", "/d/file") {
		t.Fatal("the oldest operation is still remembered past the bound")
	}
	if !hinted(ops, "paste-"+strconv.Itoa(maxOps+1), "/d/file") || !hinted(ops, "paste-3", "/d/file") {
		t.Fatal("a recent operation was forgotten")
	}
	if len(ops.ops) > maxOps {
		t.Fatalf("%d operations are remembered", len(ops.ops))
	}
}
