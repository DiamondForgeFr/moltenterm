// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package pdftext

import (
	"bytes"
	"fmt"
	"strings"
	"testing"
	"unicode/utf8"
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

// What a file makes the reader write is the file's size times the length of what each code stands for. The length of a
// destination is cut where the map is read, and a string shown is decoded only as far as the writer has room, so the text
// held is bounded by the limit, whatever the map says and however often a code is shown. The checks are on lengths.

func longDestination(units int) string {
	return "<" + strings.Repeat("0041", units) + ">"
}

func TestADestinationOfAMapIsCutWhereItIsRead(t *testing.T) {
	t.Parallel()
	long := longDestination(8 * maxDestUnits)
	cmap := "1 begincodespacerange <0000> <FFFF> endcodespacerange\n" +
		"1 beginbfchar <0001> " + long + " endbfchar\n" +
		"2 beginbfrange <0010> <001F> " + long + " <0020> <0021> [" + long + " <0041>] endbfrange\n"
	work, entries := DefaultLimits().work(), budget{left: maxMapEntries}
	f := &font{codeLen: 2}
	f.readCMap([]byte(cmap), &work, &entries)
	if got := len(f.toUni[1]); got != maxDestUnits {
		t.Errorf("a code of a bfchar stands for %d characters, %d expected", got, maxDestUnits)
	}
	if len(f.ranges) != 2 {
		t.Fatalf("%d ranges kept, 2 expected", len(f.ranges))
	}
	if got := len(f.ranges[0].units); got != maxDestUnits {
		t.Errorf("the base of a range is %d units, %d expected", got, maxDestUnits)
	}
	if got := len(f.ranges[1].list[0]); got != maxDestUnits {
		t.Errorf("a string of a list is %d characters, %d expected", got, maxDestUnits)
	}
	if s, _ := f.lookup(0x15); len(s) != maxDestUnits {
		t.Errorf("a code of a range stands for %d characters, %d expected", len(s), maxDestUnits)
	}
	if s, _ := f.lookup(0x21); s != "A" {
		t.Errorf("a short string of a list is %q, \"A\" expected", s)
	}
}

func TestAStringIsDecodedOnlyAsFarAsTheRoomItIsGiven(t *testing.T) {
	t.Parallel()
	cmap := "1 begincodespacerange <0000> <FFFF> endcodespacerange\n1 beginbfchar <0001> " + longDestination(maxDestUnits) + " endbfchar\n"
	work, entries := DefaultLimits().work(), budget{left: maxMapEntries}
	mapped := &font{codeLen: 2}
	mapped.readCMap([]byte(cmap), &work, &entries)
	const room = 1000
	for _, c := range []struct {
		name  string
		f     *font
		shown []byte
	}{
		{"a code of a map", mapped, bytes.Repeat([]byte{0, 1}, 100_000)},
		{"no font", nil, bytes.Repeat([]byte{0xE9}, 100_000)},
		{"a simple font", &font{codeLen: 1, base: &winAnsi}, bytes.Repeat([]byte{0xE9}, 100_000)},
	} {
		got := len(c.f.decode(c.shown, room))
		if got < room || got > room+3*maxDestUnits {
			t.Errorf("%s: %d bytes of text for a room of %d", c.name, got, room)
		}
		if got := len(c.f.decode(c.shown, 0)); got != 0 {
			t.Errorf("%s: %d bytes of text for no room", c.name, got)
		}
	}
}

func TestTheWriterNeverHoldsMoreThanItsLimit(t *testing.T) {
	t.Parallel()
	w := textWriter{max: 100}
	w.put(strings.Repeat("é", 1000))
	if w.b.Len() > 100 || !utf8.ValidString(w.b.String()) {
		t.Errorf("%d bytes held for a limit of 100, valid %v", w.b.Len(), utf8.ValidString(w.b.String()))
	}
	small := textWriter{max: 10}
	small.put("abcdefghi")
	small.line()
	small.put("xyz")
	if small.b.Len() > 10 {
		t.Errorf("%d bytes held for a limit of 10", small.b.Len())
	}
}

// showWithin shows the pages of a file into a writer of the given limit and tells how much the writer holds.
func showWithin(t *testing.T, data []byte, limit int) int {
	t.Helper()
	limits := DefaultLimits()
	d := readObjects(t, data, limits)
	out := textWriter{max: limit}
	for _, pg := range d.pages(limits.MaxPages) {
		d.showPage(pg, &out)
	}
	return out.b.Len()
}

func contentFile(t *testing.T, content string, font string, cmap string) []byte {
	t.Helper()
	b := newBuilder()
	b.obj(1, "<< /Type /Catalog /Pages 2 0 R >>")
	b.obj(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>")
	b.obj(3, "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F2 5 0 R >> >> /Contents 4 0 R >>")
	b.stream(4, "/Filter /FlateDecode", deflate(t, content))
	b.obj(5, font)
	if cmap != "" {
		b.stream(6, "/Filter /FlateDecode", deflate(t, cmap))
	}
	return b.finish(1)
}

// The files the independent review measured: one entry of 512K units shown 200 times took 346 MB at its peak.
func TestAMapThatMakesLongTextForACodeIsShownOnlyUpToTheLimit(t *testing.T) {
	t.Parallel()
	const limit = 4096
	cmap := "1 begincodespacerange <0000> <FFFF> endcodespacerange\n"
	font := "<< /Type /Font /Subtype /Type0 /Encoding /Identity-H /ToUnicode 6 0 R >>"
	shown := "BT /F2 12 Tf <" + strings.Repeat("0001", 4000) + "> Tj ET"
	for _, c := range []struct{ name, cmap string }{
		{"bfchar", cmap + "1 beginbfchar <0001> " + longDestination(512<<10) + " endbfchar\n"},
		{"bfrange", cmap + "1 beginbfrange <0000> <00FF> " + longDestination(512<<10) + " endbfrange\n"},
	} {
		if got := showWithin(t, contentFile(t, shown, font, c.cmap), limit); got == 0 || got > limit {
			t.Errorf("%s: %d bytes held for a limit of %d", c.name, got, limit)
		}
	}
}

func TestAHugeStringOrArrayIsShownOnlyUpToTheLimit(t *testing.T) {
	t.Parallel()
	const limit = 4096
	font := "<< /Type /Font /Subtype /Type1 /BaseFont /Sample >>"
	for _, c := range []struct{ name, content string }{
		{"Tj", "BT /F2 12 Tf (" + strings.Repeat("é", 1<<20) + ") Tj ET"},
		{"Tj, no font", "BT (" + strings.Repeat("a", 1<<20) + ") Tj ET"},
		{"quote", "BT /F2 12 Tf (" + strings.Repeat("a", 1<<20) + ") ' ET"},
		{"TJ", "BT /F2 12 Tf [" + strings.Repeat("(abc) -300 ", 100_000) + "] TJ ET"},
	} {
		if got := showWithin(t, contentFile(t, c.content, font, ""), limit); got == 0 || got > limit {
			t.Errorf("%s: %d bytes held for a limit of %d", c.name, got, limit)
		}
	}
}

// A font that is not an object of its own is read each time a page chooses it: a page that chooses it again and again
// would read its map again and again, and the streams it asks for use up what the file may inflate.
func TestAFontChosenManyTimesByAPageIsReadOnce(t *testing.T) {
	t.Parallel()
	cmap := "1 begincodespacerange <0000> <FFFF> endcodespacerange\n1 beginbfchar <0001> <0041> endbfchar\n"
	content := "BT " + strings.Repeat("/F2 12 Tf ", 2000) + "<0001> Tj ET"
	b := newBuilder()
	b.obj(1, "<< /Type /Catalog /Pages 2 0 R >>")
	b.obj(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>")
	b.obj(3, "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F2 << /Type /Font /Subtype /Type0 /ToUnicode 6 0 R >> >> >> /Contents 4 0 R >>")
	b.stream(4, "", []byte(content))
	b.stream(6, "", []byte(cmap))
	d := readObjects(t, b.finish(1), DefaultLimits())
	pages := d.pages(DefaultLimits().MaxPages)
	if len(pages) != 1 {
		t.Fatalf("%d pages", len(pages))
	}
	out := textWriter{max: 100}
	d.showPage(pages[0], &out)
	if got := out.b.String(); got != "A" {
		t.Errorf("text = %q", got)
	}
	if want := len(content) + len(cmap); d.decoded > want {
		t.Errorf("%d bytes read for a page of %d and a map of %d: the map was read again", d.decoded, len(content), len(cmap))
	}
}

func TestAnEncodingListIsReadOnlyAsFarAsItsLimit(t *testing.T) {
	t.Parallel()
	d := &doc{objects: map[int]any{}}
	list := array{}
	for i := 0; i < maxDifferences; i++ {
		list = append(list, float64(65))
	}
	if got := d.differences(append(list, name("B"))); len(got) != 0 {
		t.Errorf("%d codes named past the limit of the list", len(got))
	}
	if got := d.differences(array{float64(65), name("B")}); got[65] != 'B' {
		t.Errorf("code 65 is %q, \"B\" expected", got[65])
	}
}
