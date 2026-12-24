// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package convimage

import (
	"bytes"
	"encoding/binary"
	"hash/crc32"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"image/png"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// FR-CONV-003 (#3070), AC-7 and AC-8: the copies of a message's images. Every picture here is invented: a few pixels of
// one colour.

const testBlock = "0b1c2d3e-4f50-4a61-8b72-93a4b5c6d7e8"

func tinyImage() image.Image {
	img := image.NewRGBA(image.Rect(0, 0, 3, 2))
	for x := 0; x < 3; x++ {
		for y := 0; y < 2; y++ {
			img.Set(x, y, color.RGBA{R: 200, G: 120, B: 40, A: 255})
		}
	}
	return img
}

func pngBytes(t *testing.T) []byte {
	t.Helper()
	var b bytes.Buffer
	if err := png.Encode(&b, tinyImage()); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func jpegBytes(t *testing.T) []byte {
	t.Helper()
	var b bytes.Buffer
	if err := jpeg.Encode(&b, tinyImage(), nil); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func gifBytes(t *testing.T) []byte {
	t.Helper()
	var b bytes.Buffer
	if err := gif.Encode(&b, tinyImage(), nil); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

// pngClaiming builds a PNG whose header claims w x h and which is whole by its chunks, with almost nothing behind the
// header: what a decompression bomb looks like before anything decodes it.
func pngClaiming(w, h uint32) []byte {
	var b bytes.Buffer
	b.Write([]byte("\x89PNG\r\n\x1a\n"))
	chunk := func(kind string, body []byte) {
		var length [4]byte
		binary.BigEndian.PutUint32(length[:], uint32(len(body)))
		b.Write(length[:])
		b.WriteString(kind)
		b.Write(body)
		crc := crc32.NewIEEE()
		crc.Write([]byte(kind))
		crc.Write(body)
		var sum [4]byte
		binary.BigEndian.PutUint32(sum[:], crc.Sum32())
		b.Write(sum[:])
	}
	header := make([]byte, 13)
	binary.BigEndian.PutUint32(header[0:4], w)
	binary.BigEndian.PutUint32(header[4:8], h)
	header[8], header[9] = 8, 0
	chunk("IHDR", header)
	chunk("IDAT", []byte{0x78, 0x9c, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01})
	chunk("IEND", nil)
	return b.Bytes()
}

func newStore(t *testing.T) *Store {
	t.Helper()
	return MakeStore(t.TempDir())
}

func TestAnImageOfEachRasterTypeIsKept(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		data []byte
		mime string
		ext  string
	}{
		"png":  {pngBytes(t), "image/png", ".png"},
		"jpeg": {jpegBytes(t), "image/jpeg", ".jpg"},
		"gif":  {gifBytes(t), "image/gif", ".gif"},
	} {
		s := newStore(t)
		got := s.Stage(testBlock, tc.data)
		if got.Result != StatusStaged || got.Mime != tc.mime || got.Width != 3 || got.Height != 2 || got.Bytes != len(tc.data) || !ValidId(got.Id) {
			t.Fatalf("%s: got %+v", name, got)
		}
		path, ok := s.PathOf(testBlock, got.Id)
		if !ok || filepath.Ext(path) != tc.ext {
			t.Fatalf("%s: path %q found %v", name, path, ok)
		}
		kept, err := os.ReadFile(path)
		if err != nil || !bytes.Equal(kept, tc.data) {
			t.Fatalf("%s: the copy is not the image that was handed over (%v)", name, err)
		}
	}
}

// The type is told from the bytes, never from what the window or the name says (the window says nothing of it).
func TestTheTypeIsToldFromTheBytes(t *testing.T) {
	t.Parallel()
	svg := []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>`)
	for name, data := range map[string][]byte{
		"an SVG named like a PNG":     svg,
		"an SVG after a PNG's name":   append([]byte("\x89PNG\r\n\x1a\n"), svg...),
		"plain text":                  []byte("not an image at all"),
		"an HTML page":                []byte("<!doctype html><html><body>hi</body></html>"),
		"a PDF":                       []byte("%PDF-1.7\n1 0 obj\n"),
		"a BMP":                       append([]byte("BM"), make([]byte, 60)...),
		"a bare RIFF that is no WebP": append([]byte("RIFF\x10\x00\x00\x00WAVEfmt "), make([]byte, 8)...),
	} {
		got := newStore(t).Stage(testBlock, data)
		if got.Result != StatusRefused || (got.Reason != ReasonNotImage && got.Reason != ReasonMalformed) || got.Id != "" || got.MessageText == nil {
			t.Errorf("%s: got %+v", name, got)
		}
	}
}

func TestAnImageThatIsNotWholeIsRefused(t *testing.T) {
	t.Parallel()
	whole := pngBytes(t)
	jpg := jpegBytes(t)
	gifData := gifBytes(t)
	for name, data := range map[string][]byte{
		"a PNG cut short":               whole[:len(whole)-9],
		"a PNG with garbage after IEND": append(append([]byte{}, whole...), []byte("trailing bytes")...),
		"a PNG with no end chunk":       whole[:len(whole)-12],
		"a JPEG cut short":              jpg[:len(jpg)-6],
		"a GIF cut short":               gifData[:len(gifData)-5],
		"only a signature":              []byte("\x89PNG\r\n\x1a\n"),
	} {
		got := newStore(t).Stage(testBlock, data)
		if got.Result != StatusRefused || got.Reason != ReasonMalformed {
			t.Errorf("%s: got %+v", name, got)
		}
	}
}

// The header's claim is read and no pixel is decoded: an image that would need gigabytes to decode is refused by its
// header alone, and the same bytes of an ordinary size are kept.
func TestAnImageClaimingTooManyPixelsIsRefusedBeforeAnythingDecodesIt(t *testing.T) {
	t.Parallel()
	if got := newStore(t).Stage(testBlock, pngClaiming(100000, 100000)); got.Reason != ReasonPixels {
		t.Fatalf("a bomb: got %+v", got)
	}
	if got := newStore(t).Stage(testBlock, pngClaiming(20000, 4)); got.Reason != ReasonPixels {
		t.Fatalf("a side over the limit: got %+v", got)
	}
	if got := newStore(t).Stage(testBlock, pngClaiming(9000, 9000)); got.Reason != ReasonPixels {
		t.Fatalf("81 million pixels in a header that is under the side limit but over the pixel limit: got %+v", got)
	}
	if got := newStore(t).Stage(testBlock, pngClaiming(7000, 7000)); got.Result != StatusStaged {
		t.Fatalf("49 million pixels are within the limit: got %+v", got)
	}
	if got := newStore(t).Stage(testBlock, pngClaiming(8, 8)); got.Result != StatusStaged {
		t.Fatalf("an ordinary header: got %+v", got)
	}
}

func TestAnImageOverTheSizeLimitIsRefused(t *testing.T) {
	t.Parallel()
	big := append(pngBytes(t), make([]byte, MaxBytes)...)
	if got := newStore(t).Stage(testBlock, big); got.Reason != ReasonTooLarge {
		t.Fatalf("got %+v", got)
	}
	if got := newStore(t).Stage(testBlock, nil); got.Reason != ReasonEmpty {
		t.Fatalf("empty: got %+v", got)
	}
}

func TestACopyIsPrivateAndInTheCacheFolderOnly(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	project := t.TempDir()
	s := MakeStore(root)
	got := s.Stage(testBlock, pngBytes(t))
	path, ok := s.PathOf(testBlock, got.Id)
	if !ok {
		t.Fatal("not found")
	}
	rel, err := filepath.Rel(root, path)
	if err != nil || strings.HasPrefix(rel, "..") {
		t.Fatalf("%s is not under the cache folder %s", path, root)
	}
	if strings.HasPrefix(path, project) {
		t.Fatalf("%s is in the project %s", path, project)
	}
	if !strings.HasPrefix(filepath.Base(path), got.Id) || filepath.Dir(path) != filepath.Join(root, DirName, testBlock) {
		t.Fatalf("the path is not built from the folder and the random id: %s", path)
	}
	if runtime.GOOS == "windows" {
		return
	}
	for _, p := range []string{filepath.Join(root, DirName), filepath.Dir(path)} {
		if info, err := os.Stat(p); err != nil || info.Mode().Perm() != 0700 {
			t.Errorf("folder %s: %v %v", p, info, err)
		}
	}
	if info, err := os.Stat(path); err != nil || info.Mode().Perm() != 0600 {
		t.Errorf("file: %v %v", info, err)
	}
}

// A folder made earlier with a looser mode is tightened, whatever the umask or an older version did.
func TestALooseFolderIsTightened(t *testing.T) {
	t.Parallel()
	if runtime.GOOS == "windows" {
		t.Skip("modes are not enforced")
	}
	root := t.TempDir()
	dir := filepath.Join(root, DirName, testBlock)
	if err := os.MkdirAll(dir, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(dir, 0755); err != nil {
		t.Fatal(err)
	}
	MakeStore(root).Stage(testBlock, pngBytes(t))
	if info, err := os.Stat(dir); err != nil || info.Mode().Perm() != 0700 {
		t.Fatalf("%v %v", info, err)
	}
}

func TestAPathIsFoundOnlyForAnIdOfOurs(t *testing.T) {
	t.Parallel()
	s := newStore(t)
	got := s.Stage(testBlock, pngBytes(t))
	other := "99999999-aaaa-4bbb-8ccc-dddddddddddd"
	for name, tc := range map[string]struct{ block, id string }{
		"another terminal":         {other, got.Id},
		"a traversal":              {testBlock, "../" + got.Id},
		"a traversal in the block": {"../" + testBlock, got.Id},
		"an id with a suffix":      {testBlock, got.Id + ".png"},
		"a short id":               {testBlock, got.Id[:8]},
		"a capital id":             {testBlock, strings.ToUpper(got.Id)},
		"an empty id":              {testBlock, ""},
		"an empty block":           {"", got.Id},
	} {
		if path, ok := s.PathOf(tc.block, tc.id); ok {
			t.Errorf("%s: found %s", name, path)
		}
	}
	if _, ok := s.PathOf(testBlock, got.Id); !ok {
		t.Fatal("the copy itself is not found")
	}
}

func TestACopyReplacedByALinkIsNotFound(t *testing.T) {
	t.Parallel()
	if runtime.GOOS == "windows" {
		t.Skip("links need a privilege")
	}
	s := newStore(t)
	got := s.Stage(testBlock, pngBytes(t))
	path, _ := s.PathOf(testBlock, got.Id)
	elsewhere := filepath.Join(t.TempDir(), "secret.png")
	if err := os.WriteFile(elsewhere, pngBytes(t), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(elsewhere, path); err != nil {
		t.Fatal(err)
	}
	if found, ok := s.PathOf(testBlock, got.Id); ok {
		t.Fatalf("a link was taken for the copy: %s", found)
	}
}

func TestACopyIsDeletedWhenItIsDroppedAndAfterItTheTerminalCloses(t *testing.T) {
	t.Parallel()
	s := newStore(t)
	a := s.Stage(testBlock, pngBytes(t))
	b := s.Stage(testBlock, jpegBytes(t))
	pathA, _ := s.PathOf(testBlock, a.Id)
	s.Drop(testBlock, a.Id)
	if _, err := os.Lstat(pathA); !os.IsNotExist(err) {
		t.Fatalf("the dropped copy is still there: %v", err)
	}
	if _, ok := s.PathOf(testBlock, b.Id); !ok {
		t.Fatal("dropping one copy took the other")
	}
	pathB, _ := s.PathOf(testBlock, b.Id)
	s.DropBlock(testBlock)
	if _, err := os.Lstat(pathB); !os.IsNotExist(err) {
		t.Fatalf("a copy outlived its terminal: %v", err)
	}
	if _, err := os.Lstat(filepath.Dir(pathB)); !os.IsNotExist(err) {
		t.Fatalf("the terminal's folder is still there: %v", err)
	}
	// What is not an id of ours deletes nothing.
	c := s.Stage(testBlock, gifBytes(t))
	s.Drop(testBlock, "../"+c.Id)
	s.Drop("../"+testBlock, c.Id)
	if _, ok := s.PathOf(testBlock, c.Id); !ok {
		t.Fatal("a bad id deleted a copy")
	}
}

func TestTheSweepDeletesOnlyWhatIsOld(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	s := MakeStore(root)
	old := s.Stage(testBlock, pngBytes(t))
	fresh := s.Stage(testBlock, jpegBytes(t))
	oldPath, _ := s.PathOf(testBlock, old.Id)
	longAgo := time.Now().Add(-SweepAge - time.Hour)
	if err := os.Chtimes(oldPath, longAgo, longAgo); err != nil {
		t.Fatal(err)
	}
	// A folder of a terminal that is gone, holding only an old copy, goes with it.
	gone := "11111111-2222-4333-8444-555555555555"
	g := s.Stage(gone, gifBytes(t))
	gonePath, _ := s.PathOf(gone, g.Id)
	if err := os.Chtimes(gonePath, longAgo, longAgo); err != nil {
		t.Fatal(err)
	}
	if removed := s.Sweep(); removed != 2 {
		t.Fatalf("removed %d", removed)
	}
	if _, ok := s.PathOf(testBlock, old.Id); ok {
		t.Error("the old copy is still there")
	}
	if _, ok := s.PathOf(testBlock, fresh.Id); !ok {
		t.Error("the fresh copy was swept")
	}
	if _, err := os.Lstat(filepath.Dir(gonePath)); !os.IsNotExist(err) {
		t.Error("the folder of a gone terminal is still there")
	}
}

func TestATerminalHoldsAtMostSomeCopies(t *testing.T) {
	t.Parallel()
	s := newStore(t)
	data := pngBytes(t)
	for i := 0; i < MaxPerBlock; i++ {
		if got := s.Stage(testBlock, data); got.Result != StatusStaged {
			t.Fatalf("copy %d: %+v", i, got)
		}
	}
	if got := s.Stage(testBlock, data); got.Reason != ReasonTooMany {
		t.Fatalf("got %+v", got)
	}
	if got := s.Stage("11111111-2222-4333-8444-555555555555", data); got.Result != StatusStaged {
		t.Fatalf("another terminal is held to the first one's limit: %+v", got)
	}
}

func TestOnlyATerminalsIdMakesAFolder(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	s := MakeStore(root)
	for _, block := range []string{"", "..", "../x", "a/b", `a\b`, "short", strings.Repeat("a", 65), "id with spaces!"} {
		if got := s.Stage(block, pngBytes(t)); got.Result != StatusRefused || got.Reason != ReasonBadBlock {
			t.Errorf("%q: got %+v", block, got)
		}
	}
	if entries, err := os.ReadDir(root); err == nil && len(entries) != 0 {
		t.Fatalf("a refused request made a folder: %v", entries)
	}
}
