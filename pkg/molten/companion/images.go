// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"encoding/base64"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// Pasted images (#2455, FR-SHELL-018): the message a companion shows may name an image the developer pasted ("[Image
// #3]"). The view carries the text only. When the popover of such a chip opens, the window asks wavesrv for the image,
// which reads it from the session's own transcript: the image it holds inline, or the file it records. The window never
// names a path, so a request cannot point at a file of its choosing; a path the transcript records is served only if it
// is a regular image file of a known type and small enough. Nothing is uploaded and no copy is written.

const (
	// MaxImageBytes is the largest image served: the window holds it in memory, as a data URL.
	MaxImageBytes = 6 * 1024 * 1024
	// A record's line holds the image as base64 (4/3 of its size) next to the record's other fields.
	imageLineMax = 12 * 1024 * 1024
	imageMaxN    = 1 << 20
	imageReadBuf = 1 << 20
)

// ImageView is a pasted image for the window: the bytes of the image (base64 on the wire) and their media type.
type ImageView struct {
	Mime string `json:"mime"`
	Data []byte `json:"data"`
}

// ImageFinder is an adapter whose transcripts hold the pasted images of its agent's user messages.
type ImageFinder interface {
	// ImageRecord reads one line of a transcript: the images it holds, or the files of the images of another. ok is false
	// for a line that tells nothing of them, which is nearly all of them.
	ImageRecord(line []byte) (rec imageRecord, ok bool)
}

// imageCounter is a finder whose transcripts number no image: an image's number is its rank in the whole session.
type imageCounter interface {
	// countsImages tells whether the ranks of a transcript of this size are the ones its messages show.
	countsImages(size int64) bool
}

func imagesCounted(finder ImageFinder, size int64) (counted bool, readable bool) {
	c, ok := finder.(imageCounter)
	if !ok {
		return false, true
	}
	return true, c.countsImages(size)
}

func errNoImage() error {
	return uimsg.Errorf(uimsg.Make("companion.noimage"), "no such image in the session")
}

// errImageUnread is for an image that may well be there and was not read this time: asking again can give it.
func errImageUnread() error {
	return uimsg.Errorf(uimsg.Make("companion.imageunread"), "the image was not read for now")
}

func (m *Manager) Image(blockId string, n int, at int64) (ImageView, error) {
	w := m.watcher(blockId)
	if w == nil {
		return ImageView{}, errNotOpen()
	}
	return w.image(n, at)
}

func (w *watcher) image(n int, at int64) (ImageView, error) {
	w.lock.Lock()
	path := w.path
	hasSession := w.session != nil
	w.lock.Unlock()
	if !hasSession || path == "" {
		return ImageView{}, errNoSession()
	}
	finder, ok := w.adapter.(ImageFinder)
	if !ok {
		return ImageView{}, errNoImage()
	}
	return readSessionImage(finder, path, n, at)
}

// readSessionImage reads the image numbered n of the message dated at (Unix ms; the newest message that holds the number when
// the window does not know the time).
func readSessionImage(finder ImageFinder, path string, n int, at int64) (ImageView, error) {
	if n < 1 || n > imageMaxN {
		return ImageView{}, errNoImage()
	}
	return sessionImages.find(finder, path, n, at)
}

// sniffImage tells the media type of image bytes by their signature, whatever their name or what the transcript says.
// Only the raster types a window shows; SVG, which may carry markup, is not one.
func sniffImage(data []byte) (string, bool) {
	switch mime := http.DetectContentType(data); mime {
	case "image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp":
		return mime, true
	}
	return "", false
}

func decodeImage(b64 string) (ImageView, error) {
	if base64.StdEncoding.DecodedLen(len(b64)) > MaxImageBytes+3 {
		return ImageView{}, fmt.Errorf("the image is larger than %d bytes", MaxImageBytes)
	}
	data, err := base64.StdEncoding.DecodeString(b64)
	if err != nil {
		return ImageView{}, fmt.Errorf("the image is not base64")
	}
	if len(data) > MaxImageBytes {
		return ImageView{}, fmt.Errorf("the image is larger than %d bytes", MaxImageBytes)
	}
	mime, ok := sniffImage(data)
	if !ok {
		return ImageView{}, fmt.Errorf("the data is not an image")
	}
	return ImageView{Mime: mime, Data: data}, nil
}

var imageExtensions = map[string]bool{".png": true, ".jpg": true, ".jpeg": true, ".gif": true, ".webp": true, ".bmp": true}

// readImageFile reads an image file the transcript records. The path is the transcript's word, so it is checked
// before it is opened: absolute, a regular file once its links are followed, an image extension and, read, an image
// signature, within MaxImageBytes.
func readImageFile(path string) (ImageView, error) {
	if path == "" || len(path) > MaxPathBytes || strings.ContainsRune(path, 0) || !filepath.IsAbs(path) {
		return ImageView{}, fmt.Errorf("not an absolute image path")
	}
	if !imageExtensions[strings.ToLower(filepath.Ext(path))] {
		return ImageView{}, fmt.Errorf("not an image file")
	}
	resolved, err := filepath.EvalSymlinks(filepath.Clean(path))
	if err != nil {
		return ImageView{}, fmt.Errorf("image not found")
	}
	info, err := os.Stat(resolved)
	if err != nil || !info.Mode().IsRegular() {
		return ImageView{}, fmt.Errorf("the image is not a regular file")
	}
	if info.Size() > MaxImageBytes {
		return ImageView{}, fmt.Errorf("the image is larger than %d bytes", MaxImageBytes)
	}
	f, err := os.Open(resolved)
	if err != nil {
		return ImageView{}, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, MaxImageBytes+1))
	if err != nil || len(data) > MaxImageBytes {
		return ImageView{}, fmt.Errorf("the image cannot be read")
	}
	mime, ok := sniffImage(data)
	if !ok {
		return ImageView{}, fmt.Errorf("the file is not an image")
	}
	return ImageView{Mime: mime, Data: data}, nil
}

// imageNumbers reads the "[Image #N]" placeholders of a text, in order of appearance.
func imageNumbers(text string) []int {
	var rtn []int
	for _, m := range imagePlaceholderRegex.FindAllStringSubmatch(text, -1) {
		if n := atoiSafe(m[1]); n > 0 {
			rtn = append(rtn, n)
		}
	}
	return rtn
}
