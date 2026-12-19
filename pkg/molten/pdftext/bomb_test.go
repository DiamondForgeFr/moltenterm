// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package pdftext

import (
	"fmt"
	"strings"
	"testing"
)

// A file is read by whoever wrote it. These files are made to cost the reader far more than they weigh: they must be
// refused or cut short, and what is read of them stays bounded. The checks are on what was kept, never on how long it
// took or how much was allocated, so they hold on a loaded machine.

type pair struct{ num, off int }

// addObjStm adds an object stream whose header lists the pairs and whose objects are the text that follows it.
func addObjStm(t *testing.T, b *builder, streamNum int, pairs []pair, objects string) {
	t.Helper()
	var head strings.Builder
	for _, p := range pairs {
		fmt.Fprintf(&head, "%d %d ", p.num, p.off)
	}
	extra := fmt.Sprintf("/Type /ObjStm /N %d /First %d /Filter /FlateDecode", len(pairs), head.Len())
	b.stream(streamNum, extra, deflate(t, head.String()+objects))
}

func objStmFile(t *testing.T, pairs []pair, objects string) []byte {
	t.Helper()
	b := newBuilder()
	addObjStm(t, b, 1, pairs, objects)
	return b.finish(99)
}

func readObjects(t *testing.T, data []byte, limits Limits) *doc {
	t.Helper()
	d, err := readDoc(data, limits)
	if err != nil {
		t.Fatalf("readDoc: %v", err)
	}
	return d
}

func bigArray(elems int) string {
	return "[" + strings.Repeat("0 ", elems) + "]"
}

// The amplification: every pair of the header points at the same big array, and each object number keeps its own copy of it.
func TestObjectsThatShareAnOffsetAreNotKeptOncePerNumber(t *testing.T) {
	t.Parallel()
	for _, distinct := range []bool{false, true} {
		var pairs []pair
		for i := 0; i < 20; i++ {
			num := 1000
			if distinct {
				num += i
			}
			pairs = append(pairs, pair{num, 0})
		}
		d := readObjects(t, objStmFile(t, pairs, bigArray(50_000)), DefaultLimits())
		if len(d.objects) != 1 {
			t.Errorf("distinct=%v: %d objects kept, the stream alone is expected", distinct, len(d.objects))
		}
	}
}

// The files the independent review measured at 1.7 GB for 3 KB: the elements all the objects of a file hold together
// are bounded by the one array the file holds, however many numbers point at it.
func TestAFileThatRepeatsOneBigArrayHoldsItOnce(t *testing.T) {
	t.Parallel()
	const elems = 1_000_000
	cases := []struct {
		entries  int
		distinct bool
	}{{1, false}, {20, false}, {20, true}}
	for _, c := range cases {
		var pairs []pair
		for i := 0; i < c.entries; i++ {
			num := 1000
			if c.distinct {
				num += i
			}
			pairs = append(pairs, pair{num, 0})
		}
		data := objStmFile(t, pairs, bigArray(elems))
		d := readObjects(t, data, DefaultLimits())
		held := 0
		for _, v := range d.objects {
			if list, ok := v.(array); ok {
				held += len(list)
			}
		}
		if held > elems {
			t.Errorf("%d entries, distinct=%v: %d elements held, one array of %d is the most", c.entries, c.distinct, held, elems)
		}
		if _, err := Extract(data, DefaultLimits()); err != nil {
			t.Errorf("%d entries, distinct=%v: %v", c.entries, c.distinct, err)
		}
	}
}

func TestAnObjectStreamWhoseOffsetsDoNotGrowOrLeaveItIsRefused(t *testing.T) {
	t.Parallel()
	const objects = "[1] [2] [3] "
	good := []pair{{10, 0}, {11, 4}, {12, 8}}
	d := readObjects(t, objStmFile(t, good, objects), DefaultLimits())
	for _, num := range []int{10, 11, 12} {
		if _, ok := d.objects[num]; !ok {
			t.Fatalf("object %d of a good stream is missing", num)
		}
	}
	refused := map[string][]pair{
		"repeated":      {{10, 0}, {11, 4}, {12, 4}},
		"backwards":     {{10, 0}, {11, 8}, {12, 4}},
		"past the end":  {{10, 0}, {11, 4}, {12, 4000}},
		"before First":  {{10, 0}, {11, -4}},
		"negative num":  {{-10, 0}, {11, 4}},
		"all the same":  {{10, 0}, {11, 0}, {12, 0}},
		"back to first": {{10, 0}, {11, 4}, {12, 0}},
	}
	for name, pairs := range refused {
		d := readObjects(t, objStmFile(t, pairs, objects), DefaultLimits())
		if len(d.objects) != 1 {
			t.Errorf("%s: %d objects kept, the stream alone is expected", name, len(d.objects))
		}
	}
}

// An object is read in its own bytes, up to the next one's: one that is not closed does not go on into the next.
func TestAnObjectOfAStreamIsReadInItsOwnBytes(t *testing.T) {
	t.Parallel()
	d := readObjects(t, objStmFile(t, []pair{{10, 0}, {11, 5}}, "[1 2 (abc)"), DefaultLimits())
	first, ok := d.objects[10].(array)
	if !ok || len(first) != 2 {
		t.Errorf("first object = %#v, want the two numbers it holds", d.objects[10])
	}
	if s, ok := d.objects[11].(str); !ok || string(s) != "abc" {
		t.Errorf("second object = %#v", d.objects[11])
	}
}

func TestTheObjectsOfAllTheStreamsAreCounted(t *testing.T) {
	t.Parallel()
	b := newBuilder()
	for s := 0; s < 2; s++ {
		var pairs []pair
		var objects strings.Builder
		for i := 0; i < 100; i++ {
			pairs = append(pairs, pair{1000*(s+1) + i, 2 * i})
			objects.WriteString("0 ")
		}
		addObjStm(t, b, s+1, pairs, objects.String())
	}
	limits := DefaultLimits()
	limits.MaxObjects = 150
	d := readObjects(t, b.finish(99), limits)
	if len(d.objects) > limits.MaxObjects {
		t.Errorf("%d objects kept, %d allowed", len(d.objects), limits.MaxObjects)
	}
}

// What an object can make the parser read is bounded by the budget, which every object of the file shares.
func TestTheWorkOfReadingObjectsIsBudgeted(t *testing.T) {
	t.Parallel()
	const elems = 200_000
	limits := DefaultLimits()
	limits.MaxWork = 1 << 20
	data := objStmFile(t, []pair{{10, 0}}, bigArray(elems))
	d := readObjects(t, data, limits)
	if !d.work.spent() {
		t.Errorf("the budget was not spent: %d left", d.work.left)
	}
	if list, ok := d.objects[10].(array); ok && len(list) > limits.MaxWork/valueCost {
		t.Errorf("%d elements were read out of a budget of %d", len(list), limits.MaxWork)
	}
	if _, err := Extract(data, limits); err != nil {
		t.Errorf("a file that spent its budget is read as far as it went: %v", err)
	}
}

func TestTheBudgetOfAFileIsTheSameForEveryObjectStream(t *testing.T) {
	t.Parallel()
	b := newBuilder()
	for s := 1; s <= 10; s++ {
		addObjStm(t, b, s, []pair{{100 * s, 0}}, bigArray(10_000))
	}
	limits := DefaultLimits()
	limits.MaxWork = 100_000
	d := readObjects(t, b.finish(99), limits)
	kept := 0
	for num := 100; num <= 1000; num += 100 {
		if _, ok := d.objects[num]; ok {
			kept++
		}
	}
	if kept == 0 || kept == 10 || !d.work.spent() {
		t.Errorf("%d of 10 streams read, spent=%v: some are read and the rest are left", kept, d.work.spent())
	}
}

// bombRanges is the size of the map the independent review sent: about 2 KB of ranges that each cover 65,536 codes of four
// bytes, which filled a table of 65 million codes (3.7 GB) when each code was an entry of its own.
const bombRanges = 1000

func bombCMap(ranges int) string {
	var cm strings.Builder
	cm.WriteString("begincmap\n1 begincodespacerange\n<00000000> <FFFFFFFF>\nendcodespacerange\n")
	fmt.Fprintf(&cm, "%d beginbfrange\n", ranges)
	for j := 0; j < ranges; j++ {
		fmt.Fprintf(&cm, "<%04X0000> <%04XFFFF> <0041>\n", j, j)
	}
	cm.WriteString("endbfrange\nendcmap\n")
	return cm.String()
}

// What a map holds grows with the file, never with the codes its ranges cover: a range is a range, resolved when a code is
// shown, and counts for one entry.
func TestARangeOfAFontMapIsKeptAsARangeNotAsItsCodes(t *testing.T) {
	t.Parallel()
	work, entries := DefaultLimits().work(), budget{left: maxMapEntries}
	f := &font{codeLen: 1}
	f.readCMap([]byte(bombCMap(bombRanges)), &work, &entries)
	if len(f.toUni) != 0 {
		t.Errorf("%d codes kept one by one, the ranges are expected to stay ranges", len(f.toUni))
	}
	if len(f.ranges) != bombRanges {
		t.Errorf("%d ranges kept, %d expected", len(f.ranges), bombRanges)
	}
	if held := maxMapEntries - entries.left; held != bombRanges {
		t.Errorf("the map holds %d entries, %d expected: a range counts for one", held, bombRanges)
	}
	if f.codeLen != 4 {
		t.Errorf("code length %d, 4 expected", f.codeLen)
	}
	for _, c := range []struct {
		code uint32
		want string
		ok   bool
	}{
		{0x00000000, "A", true},
		{0x00030005, "F", true},
		{0x03E70001, "B", true},
		{0x03E8_0000, "", false},
	} {
		if got, ok := f.lookup(c.code); got != c.want || ok != c.ok {
			t.Errorf("code %08X is %q (found %v), %q (found %v) expected", c.code, got, ok, c.want, c.ok)
		}
	}
}

func TestAFileOfWideRangesStillShowsTheCodesItUses(t *testing.T) {
	t.Parallel()
	b := newBuilder()
	b.obj(1, "<< /Type /Catalog /Pages 2 0 R >>")
	b.obj(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>")
	b.obj(3, "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F2 5 0 R >> >> /Contents 4 0 R >>")
	b.stream(4, "", []byte("BT /F2 12 Tf <0003000500000000> Tj ET"))
	b.obj(5, "<< /Type /Font /Subtype /Type0 /BaseFont /Sample /Encoding /Identity-H /ToUnicode 6 0 R >>")
	b.stream(6, "/Filter /FlateDecode", deflate(t, bombCMap(bombRanges)))
	if res := extract(t, b.finish(1)); res.Text != "FA" {
		t.Fatalf("text = %q", res.Text)
	}
}

// The count of what a file's maps may hold is for the whole file, and it is a bound on what is kept, not on the time spent.
func TestTheEntriesOfAFontMapAreBounded(t *testing.T) {
	t.Parallel()
	t.Run("codes", func(t *testing.T) {
		t.Parallel()
		var cm strings.Builder
		cm.WriteString("300 beginbfchar\n")
		for j := 0; j < 300; j++ {
			fmt.Fprintf(&cm, "<%04X> <0041>\n", j)
		}
		cm.WriteString("endbfchar\n")
		work, entries := DefaultLimits().work(), budget{left: 100}
		f := &font{codeLen: 2}
		f.readCMap([]byte(cm.String()), &work, &entries)
		if len(f.toUni) != 100 {
			t.Errorf("%d codes kept, 100 allowed", len(f.toUni))
		}
	})
	t.Run("ranges", func(t *testing.T) {
		t.Parallel()
		work, entries := DefaultLimits().work(), budget{left: 5}
		f := &font{codeLen: 4}
		f.readCMap([]byte(bombCMap(20)), &work, &entries)
		if len(f.ranges) != 5 {
			t.Errorf("%d ranges kept, 5 allowed", len(f.ranges))
		}
	})
	t.Run("listed", func(t *testing.T) {
		t.Parallel()
		var cm strings.Builder
		cm.WriteString("1 beginbfrange\n<0000> <FFFF> [")
		cm.WriteString(strings.Repeat("<0041> ", 500))
		cm.WriteString("]\nendbfrange\n")
		work, entries := DefaultLimits().work(), budget{left: 100}
		f := &font{codeLen: 2}
		f.readCMap([]byte(cm.String()), &work, &entries)
		if len(f.ranges) != 0 {
			t.Errorf("a range of %d strings kept, 100 entries allowed", len(f.ranges[0].list))
		}
	})
}

// The work of reading a map still counts each value, so a map of a million small ranges is cut short too.
func TestAFontMapOfManyRangesIsReadWithinItsBudget(t *testing.T) {
	t.Parallel()
	var cmap strings.Builder
	cmap.WriteString("1000 beginbfrange\n")
	for j := 0; j < 1000; j++ {
		fmt.Fprintf(&cmap, "<%04X> <%04X> <0041>\n", 2*j, 2*j+1)
	}
	cmap.WriteString("endbfrange\n")
	f := &font{codeLen: 2}
	work, entries := budget{left: 300 * valueCost}, budget{left: maxMapEntries}
	f.readCMap([]byte(cmap.String()), &work, &entries)
	if len(f.ranges) == 0 || len(f.ranges) >= 1000 {
		t.Errorf("%d ranges read of 1000: some are read and the rest are left", len(f.ranges))
	}
	if !work.spent() {
		t.Errorf("the budget was not spent: %d left", work.left)
	}
}

// A code is looked for in the entries first, then in the ranges, whatever the order the file wrote them in; a range that
// starts inside another one is not kept, so a search finds the one range a code belongs to.
func TestTheRangesOfAFontMapAnswerInAnyOrder(t *testing.T) {
	t.Parallel()
	cmap := `1 begincodespacerange <0000> <FFFF> endcodespacerange
4 beginbfrange
<0200> <0210> <0061>
<0100> <0110> <0041>
<0108> <0120> <0078>
<0150> <0151> [<00E9>]
endbfrange
1 beginbfchar <0105> <005A> endbfchar`
	work, entries := DefaultLimits().work(), budget{left: maxMapEntries}
	f := &font{codeLen: 2}
	f.readCMap([]byte(cmap), &work, &entries)
	for i := 1; i < len(f.ranges); i++ {
		if f.ranges[i].first <= f.ranges[i-1].last {
			t.Errorf("range %d (%04X) starts inside the one before (%04X-%04X)", i, f.ranges[i].first, f.ranges[i-1].first, f.ranges[i-1].last)
		}
	}
	for _, c := range []struct {
		code uint32
		want string
		ok   bool
	}{
		{0x0102, "C", true},
		{0x0105, "Z", true},
		{0x0108, "I", true},
		{0x0115, "", false},
		{0x0150, "é", true},
		{0x0151, "", false},
		{0x0205, "f", true},
		{0x0211, "", false},
		{0x00FF, "", false},
		{0x0300, "", false},
	} {
		if got, ok := f.lookup(c.code); got != c.want || ok != c.ok {
			t.Errorf("code %04X is %q (found %v), %q (found %v) expected", c.code, got, ok, c.want, c.ok)
		}
	}
}

func TestAnArrayKeepsNoMoreThanItsLimit(t *testing.T) {
	t.Parallel()
	p := newParser([]byte(bigArray(maxElems+10)), 0, nil)
	v, err := p.value()
	if err != nil {
		t.Fatal(err)
	}
	if list, ok := v.(array); !ok || len(list) != maxElems {
		t.Errorf("array of %d elements, %d expected", len(list), maxElems)
	}
}

// A stream that many pages share is inflated until the total is reached, and no further.
func TestAStreamAskedForAgainIsNotInflatedPastTheTotal(t *testing.T) {
	t.Parallel()
	limits := DefaultLimits()
	limits.MaxTotal = 1000
	d := &doc{objects: map[int]any{}, limits: limits}
	st := &stream{dict: dict{"Filter": name("FlateDecode")}, raw: deflate(t, strings.Repeat("x", 600))}
	for i := 0; i < 5; i++ {
		d.decode(st)
		if d.decoded > limits.MaxTotal {
			t.Fatalf("call %d: %d bytes inflated, %d allowed", i+1, d.decoded, limits.MaxTotal)
		}
	}
}

func TestAPageNamesNoMoreStreamsThanItsLimit(t *testing.T) {
	t.Parallel()
	d := &doc{objects: map[int]any{}, limits: DefaultLimits()}
	var parts array
	for i := 0; i < maxContentParts+5; i++ {
		parts = append(parts, &stream{dict: dict{}, raw: []byte("x")})
	}
	content := d.contents(page{dict: dict{"Contents": parts}})
	if want := 2 * maxContentParts; len(content) != want {
		t.Errorf("content of %d bytes, %d expected", len(content), want)
	}
}
