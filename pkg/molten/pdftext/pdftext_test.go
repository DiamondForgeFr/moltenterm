// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package pdftext

import (
	"bytes"
	"compress/zlib"
	"fmt"
	"strings"
	"testing"
)

// The test files are built here, byte by byte, from synthetic text: nothing is read from disk.

type builder struct {
	buf     bytes.Buffer
	objects int
}

func newBuilder() *builder {
	b := &builder{}
	b.buf.WriteString("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n")
	return b
}

func (b *builder) obj(num int, body string) {
	fmt.Fprintf(&b.buf, "%d 0 obj\n%s\nendobj\n", num, body)
}

func (b *builder) stream(num int, extra string, data []byte) {
	fmt.Fprintf(&b.buf, "%d 0 obj\n<< /Length %d %s >>\nstream\n", num, len(data), extra)
	b.buf.Write(data)
	b.buf.WriteString("\nendstream\nendobj\n")
}

func (b *builder) finish(root int) []byte {
	fmt.Fprintf(&b.buf, "trailer\n<< /Root %d 0 R /Size 99 >>\n%%%%EOF\n", root)
	return b.buf.Bytes()
}

func deflate(t *testing.T, data string) []byte {
	t.Helper()
	var out bytes.Buffer
	zw := zlib.NewWriter(&out)
	if _, err := zw.Write([]byte(data)); err != nil {
		t.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

// onePage is a file of one page whose content is the given stream, with Helvetica as /F1.
func onePage(t *testing.T, content string, compress bool) []byte {
	t.Helper()
	b := newBuilder()
	b.obj(1, "<< /Type /Catalog /Pages 2 0 R >>")
	b.obj(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>")
	b.obj(3, "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>")
	if compress {
		b.stream(4, "/Filter /FlateDecode", deflate(t, content))
	} else {
		b.stream(4, "", []byte(content))
	}
	b.obj(5, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>")
	return b.finish(1)
}

func extract(t *testing.T, data []byte) Result {
	t.Helper()
	res, err := Extract(data, DefaultLimits())
	if err != nil {
		t.Fatalf("Extract: %v", err)
	}
	return res
}

func TestReadsTheTextOfAPage(t *testing.T) {
	t.Parallel()
	res := extract(t, onePage(t, "BT /F1 12 Tf 72 700 Td (Quarterly report) Tj 0 -14 Td (second line) Tj ET", false))
	if res.Text != "Quarterly report\nsecond line" {
		t.Fatalf("text = %q", res.Text)
	}
	if res.Pages != 1 {
		t.Fatalf("pages = %d", res.Pages)
	}
}

func TestReadsACompressedContentStream(t *testing.T) {
	t.Parallel()
	res := extract(t, onePage(t, "BT /F1 12 Tf 72 700 Td (compressed words) Tj ET", true))
	if res.Text != "compressed words" {
		t.Fatalf("text = %q", res.Text)
	}
}

func TestKerningArraysKeepWordsApart(t *testing.T) {
	t.Parallel()
	res := extract(t, onePage(t, "BT /F1 12 Tf [(Hel) -20 (lo) -300 (World) 15 (!)] TJ ET", false))
	if res.Text != "Hello World!" {
		t.Fatalf("text = %q", res.Text)
	}
}

func TestStringEscapesAndEncodings(t *testing.T) {
	t.Parallel()
	// \101 is A and \351 is é in WinAnsi; a hex string is read as bytes too.
	content := "BT /F1 12 Tf (a\\(b\\)c\\\\ \\101 caf\\351) Tj <48656C6C6F> Tj ET"
	res := extract(t, onePage(t, content, false))
	if res.Text != "a(b)c\\ A caféHello" {
		t.Fatalf("text = %q", res.Text)
	}
}

func TestOperatorsThatMoveTheTextBreakLinesAndWords(t *testing.T) {
	t.Parallel()
	content := "BT /F1 10 Tf 1 0 0 1 72 700 Tm (first) Tj 1 0 0 1 120 700 Tm (word) Tj 1 0 0 1 72 680 Tm (next line) Tj T* (below) Tj 5 0 Td (same) Tj ET"
	res := extract(t, onePage(t, content, false))
	if res.Text != "first word\nnext line\nbelow same" {
		t.Fatalf("text = %q", res.Text)
	}
}

func TestInlineImagesAreSkipped(t *testing.T) {
	t.Parallel()
	content := "q BI /W 2 /H 2 /BPC 8 /CS /G ID \x00\x01(BT)\xff\x02 EI Q BT /F1 12 Tf (after the image) Tj ET"
	res := extract(t, onePage(t, content, false))
	if res.Text != "after the image" {
		t.Fatalf("text = %q", res.Text)
	}
}

func TestToUnicodeMapsDecodeACompositeFont(t *testing.T) {
	t.Parallel()
	cmap := `/CIDInit /ProcSet findresource begin 12 dict begin begincmap
1 begincodespacerange <0000> <FFFF> endcodespacerange
2 beginbfchar <0001> <0048> <0002> <0069> endbfchar
2 beginbfrange <0003> <0005> <0041> <0010> <0011> [<00E9> <D83DDE00>] endbfrange
endcmap end end`
	b := newBuilder()
	b.obj(1, "<< /Type /Catalog /Pages 2 0 R >>")
	b.obj(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>")
	b.obj(3, "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F2 5 0 R >> >> /Contents 4 0 R >>")
	b.stream(4, "", []byte("BT /F2 12 Tf <0001000200030004000500100011> Tj ET"))
	b.obj(5, "<< /Type /Font /Subtype /Type0 /BaseFont /Sample /Encoding /Identity-H /ToUnicode 6 0 R >>")
	b.stream(6, "/Filter /FlateDecode", deflate(t, cmap))
	res := extract(t, b.finish(1))
	if res.Text != "HiABCé😀" {
		t.Fatalf("text = %q", res.Text)
	}
}

func TestACompositeFontWithoutAMapGivesNoText(t *testing.T) {
	t.Parallel()
	b := newBuilder()
	b.obj(1, "<< /Type /Catalog /Pages 2 0 R >>")
	b.obj(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>")
	b.obj(3, "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F2 5 0 R >> >> /Contents 4 0 R >>")
	b.stream(4, "", []byte("BT /F2 12 Tf <00010002> Tj ET"))
	b.obj(5, "<< /Type /Font /Subtype /Type0 /BaseFont /Sample /Encoding /Identity-H >>")
	res := extract(t, b.finish(1))
	if res.Text != "" || res.Pages != 1 {
		t.Fatalf("result = %+v", res)
	}
}

func TestDifferencesNameTheCharactersOfASimpleFont(t *testing.T) {
	t.Parallel()
	b := newBuilder()
	b.obj(1, "<< /Type /Catalog /Pages 2 0 R >>")
	b.obj(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>")
	b.obj(3, "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>")
	b.stream(4, "", []byte("BT /F1 12 Tf (\\001\\002 \\003) Tj ET"))
	b.obj(5, "<< /Type /Font /Subtype /Type1 /Encoding << /Type /Encoding /Differences [1 /fi /eacute 3 /uni00E8] >> >>")
	res := extract(t, b.finish(1))
	if res.Text != "ﬁé è" {
		t.Fatalf("text = %q", res.Text)
	}
}

func TestPagesComeInTheOrderOfThePageTree(t *testing.T) {
	t.Parallel()
	b := newBuilder()
	b.obj(1, "<< /Type /Catalog /Pages 2 0 R >>")
	b.obj(2, "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /Resources << /Font << /F1 9 0 R >> >> >>")
	b.obj(3, "<< /Type /Pages /Parent 2 0 R /Kids [7 0 R 5 0 R] /Count 2 >>")
	b.obj(4, "<< /Type /Page /Parent 2 0 R /Contents 8 0 R >>")
	b.obj(5, "<< /Type /Page /Parent 3 0 R /Contents [10 0 R 11 0 R] >>")
	b.obj(7, "<< /Type /Page /Parent 3 0 R /Contents 6 0 R >>")
	b.stream(6, "", []byte("BT /F1 12 Tf (page one) Tj ET"))
	b.stream(8, "", []byte("BT /F1 12 Tf (page four) Tj ET"))
	b.obj(9, "<< /Type /Font /Subtype /Type1 >>")
	b.stream(10, "", []byte("BT /F1 12 Tf (page two,) Tj"))
	b.stream(11, "", []byte("( in two streams) Tj ET"))
	res := extract(t, b.finish(1))
	if res.Pages != 3 {
		t.Fatalf("pages = %d", res.Pages)
	}
	if res.Text != "page one\n\npage two, in two streams\n\npage four" {
		t.Fatalf("text = %q", res.Text)
	}
}

func TestObjectStreamsAndCrossReferenceStreams(t *testing.T) {
	t.Parallel()
	inner := []string{
		"<< /Type /Catalog /Pages 2 0 R >>",
		"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
		"<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
		"<< /Type /Font /Subtype /Type1 /Encoding /WinAnsiEncoding >>",
	}
	nums := []int{1, 2, 3, 5}
	var head, body strings.Builder
	for i, o := range inner {
		fmt.Fprintf(&head, "%d %d ", nums[i], body.Len())
		body.WriteString(o)
		body.WriteString("\n")
	}
	b := newBuilder()
	packed := head.String() + body.String()
	b.stream(6, fmt.Sprintf("/Type /ObjStm /N %d /First %d /Filter /FlateDecode", len(inner), len(head.String())), deflate(t, packed))
	b.stream(4, "/Filter /FlateDecode", deflate(t, "BT /F1 12 Tf (from an object stream) Tj ET"))
	b.stream(7, "/Type /XRef /Root 1 0 R /Size 8", []byte("not read"))
	res := extract(t, b.buf.Bytes())
	if res.Text != "from an object stream" {
		t.Fatalf("text = %q", res.Text)
	}
}

func TestAnEncryptedFileIsNotRead(t *testing.T) {
	t.Parallel()
	b := newBuilder()
	b.obj(1, "<< /Type /Catalog /Pages 2 0 R >>")
	b.obj(2, "<< /Type /Pages /Kids [] /Count 0 >>")
	fmt.Fprintf(&b.buf, "trailer\n<< /Root 1 0 R /Encrypt 9 0 R >>\n")
	if _, err := Extract(b.buf.Bytes(), DefaultLimits()); err != ErrEncrypted {
		t.Fatalf("err = %v", err)
	}
}

func TestAFileThatIsNotAPdfIsAnError(t *testing.T) {
	t.Parallel()
	if _, err := Extract([]byte("hello, not a pdf"), DefaultLimits()); err == nil {
		t.Fatal("no error")
	}
}

func TestTheTextIsCutAtTheLimitOnACharacter(t *testing.T) {
	t.Parallel()
	limits := DefaultLimits()
	limits.MaxText = 20
	content := "BT /F1 12 Tf (" + strings.Repeat("\\351", 40) + ") Tj ET"
	res, err := Extract(onePage(t, content, false), limits)
	if err != nil {
		t.Fatal(err)
	}
	if res.Text != strings.Repeat("é", 10) {
		t.Fatalf("text = %q (%d bytes)", res.Text, len(res.Text))
	}
}

func TestAStreamThatSwellsPastTheLimitIsNotInflatedWhole(t *testing.T) {
	t.Parallel()
	limits := DefaultLimits()
	limits.MaxStream = 1 << 10
	content := "BT /F1 12 Tf (start) Tj ET\n" + strings.Repeat(" ", 64<<10) + "BT /F1 12 Tf (never read) Tj ET"
	res, err := Extract(onePage(t, content, true), limits)
	if err != nil {
		t.Fatal(err)
	}
	if res.Text != "start" {
		t.Fatalf("text = %q", res.Text)
	}
}

func TestUnknownFiltersAndDamagedFilesNeverPanic(t *testing.T) {
	t.Parallel()
	valid := onePage(t, "BT /F1 12 Tf 72 700 Td (Hello World) Tj ET", true)
	for cut := 0; cut < len(valid); cut += 3 {
		Extract(valid[:cut], DefaultLimits())
	}
	for i := 0; i < len(valid); i += 5 {
		damaged := append([]byte(nil), valid...)
		damaged[i] ^= 0xff
		Extract(damaged, DefaultLimits())
	}
	b := newBuilder()
	b.obj(1, "<< /Type /Catalog /Pages 2 0 R >>")
	b.obj(2, "<< /Type /Pages /Kids [2 0 R 3 0 R] /Count 1 >>")
	b.obj(3, "<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>")
	b.stream(4, "/Filter /DCTDecode", []byte("BT (x) Tj ET"))
	res := extract(t, b.finish(1))
	if res.Text != "" {
		t.Fatalf("text = %q", res.Text)
	}
	deep := "BT /F1 12 Tf " + strings.Repeat("[", 5000) + strings.Repeat("]", 5000) + " TJ ET"
	Extract(onePage(t, deep, false), DefaultLimits())
}

func TestASCIIFiltersAreDecoded(t *testing.T) {
	t.Parallel()
	b := newBuilder()
	b.obj(1, "<< /Type /Catalog /Pages 2 0 R >>")
	b.obj(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>")
	b.obj(3, "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>")
	hex := fmt.Sprintf("%X>", "BT /F1 12 Tf (hex filter) Tj ET")
	b.stream(4, "/Filter /ASCIIHexDecode", []byte(hex))
	b.obj(5, "<< /Type /Font /Subtype /Type1 >>")
	res := extract(t, b.finish(1))
	if res.Text != "hex filter" {
		t.Fatalf("text = %q", res.Text)
	}
}
