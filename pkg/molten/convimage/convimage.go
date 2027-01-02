// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Package convimage keeps the copies of the images of a message written in the conversation view (FR-CONV-003, AC-7 and
// AC-8, #3070). The window hands wavesrv the bytes of an image the developer pasted, dropped, chose or captured; wavesrv
// tells the type from the bytes (raster only), enforces the limits, writes a copy in MoltenTerm's own cache folder and
// returns an opaque id. The window never names a path, and a path is built here alone, from a random name.
//
// The copy exists so that the agent's CLI can read it when the message is typed: Claude Code turns a pasted path of an
// image into an attachment. It is deleted as soon as it is no longer needed: when the session shows the image, when the
// developer takes it out of the draft, when the terminal closes, and by a sweep when wavesrv starts. It is never written
// into the project: the root is the cache folder, which a caller gives once and never from a request.
//
// What is read of the bytes is what the type needs: the signature, the header's size and, without decoding the pixels,
// the structure that closes the file. An image that claims more pixels than MaxPixels is refused before anything would
// decode it, and a file that is not whole is refused as malformed. Nothing of an image, its name or its bytes is logged.
package convimage

import (
	"bytes"
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"

	_ "golang.org/x/image/webp"

	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

const (
	// MaxBytes is the largest image kept. The bytes cross the window's socket once, in base64, and a message of that socket
	// holds 10 MiB: 6 MiB of image is 8 MiB on the wire, with room for the rest of the call.
	MaxBytes = 6 * 1024 * 1024
	// MaxPerBlock bounds the copies a terminal holds at once, so that a draft cannot fill the disk. The images of the messages that
	// wait for the agent are among them (#3212): a few full messages, beside the one being written.
	MaxPerBlock = 48
	// MaxPixels and MaxSide bound what the header may claim: the CLI decodes the image, wavesrv never does.
	MaxPixels = 64_000_000
	MaxSide   = 16384
	// SweepAge: a copy older than this is a copy nobody came back for.
	SweepAge = 24 * time.Hour
	// SentKeep: how long the copies of a message that was typed stay after it left. The agent took each image when its
	// placeholder showed, and the window drops the copies as soon as the session shows the message; this is for the message
	// the window never saw settle (a window that was closed, a session that shows nothing), whose copies would count against
	// MaxPerBlock until SweepAge.
	SentKeep = 30 * time.Minute
	// SweepEvery: how often wavesrv sweeps while it runs, so that nothing waits for the next start.
	SweepEvery = 10 * time.Minute

	DirName  = "conversation-images"
	dirMode  = 0700
	fileMode = 0600

	StatusStaged  = "staged"
	StatusRefused = "refused"

	// Why an image is refused.
	ReasonEmpty       = "empty"
	ReasonTooLarge    = "toolarge"
	ReasonNotImage    = "notimage"
	ReasonMalformed   = "malformed"
	ReasonPixels      = "pixels"
	ReasonTooMany     = "toomany"
	ReasonUnavailable = "unavailable"
	ReasonBadBlock    = "badblock"
)

var blockIdPattern = regexp.MustCompile(`^[A-Za-z0-9-]{8,64}$`)
var imageIdPattern = regexp.MustCompile(`^[0-9a-f]{32}$`)

var extensions = map[string]string{"image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp"}

// StageResult is the answer to a window that handed over an image. Id: the opaque name of the copy, to give back when the
// message is written or the image taken out; Mime: the type the bytes are, which the window shows its thumbnail by, never
// the type it thought.
type StageResult struct {
	Result      string      `json:"result"`
	Id          string      `json:"id,omitempty"`
	Mime        string      `json:"mime,omitempty"`
	Bytes       int         `json:"bytes,omitempty"`
	Width       int         `json:"width,omitempty"`
	Height      int         `json:"height,omitempty"`
	Reason      string      `json:"reason,omitempty"`
	Message     string      `json:"message,omitempty"`
	MessageText *uimsg.Text `json:"messagetext,omitempty"`
}

// Store writes and keeps the copies under one root.
type Store struct {
	root string
	now  func() time.Time
	lock sync.Mutex
	// sent: when the message that holds a copy was typed, by the copy's path.
	sent map[string]time.Time
	// inDraft tells whether a terminal's draft names a copy: it is then kept, whatever its age (#3197).
	inDraft func(blockId string, id string) bool
}

// KeepDrafts gives what tells the copies that the drafts name. It is called with the store locked. Call it before the first
// sweep.
func (s *Store) KeepDrafts(inDraft func(blockId string, id string) bool) {
	s.lock.Lock()
	defer s.lock.Unlock()
	s.inDraft = inDraft
}

func (s *Store) keptLocked(blockId string, id string) bool {
	return s.inDraft != nil && s.inDraft(blockId, id)
}

// MakeStore keeps the copies under root/DirName. root is MoltenTerm's cache folder.
func MakeStore(root string) *Store {
	return &Store{root: filepath.Join(root, DirName), now: time.Now, sent: map[string]time.Time{}}
}

func refusal(reason string, text *uimsg.Text, message string) StageResult {
	return StageResult{Result: StatusRefused, Reason: reason, Message: message, MessageText: text}
}

func (s *Store) dirOf(blockId string) string {
	return filepath.Join(s.root, blockId)
}

// ValidBlock tells whether blockId is a terminal's id: nothing else makes a folder name.
func ValidBlock(blockId string) bool {
	return blockIdPattern.MatchString(blockId)
}

// ValidId tells whether id is an id this package made.
func ValidId(id string) bool {
	return imageIdPattern.MatchString(id)
}

// Stage keeps a copy of an image of blockId's draft, or says why it does not.
func (s *Store) Stage(blockId string, data []byte) StageResult {
	if !ValidBlock(blockId) {
		return refusal(ReasonBadBlock, uimsg.Make("termupdate.conversation.image.unavailable"), "The image cannot be kept for this terminal.")
	}
	if len(data) == 0 {
		return refusal(ReasonEmpty, uimsg.Make("termupdate.conversation.image.empty"), "The image is empty.")
	}
	if len(data) > MaxBytes {
		return refusal(ReasonTooLarge, uimsg.Make("termupdate.conversation.image.toolarge", "max", "6 MB"), "The image is larger than 6 MB.")
	}
	mime, w, h, reason := inspect(data)
	switch reason {
	case ReasonNotImage:
		return refusal(reason, uimsg.Make("termupdate.conversation.image.notimage"), "Only PNG, JPEG, GIF and WebP images can be added.")
	case ReasonMalformed:
		return refusal(reason, uimsg.Make("termupdate.conversation.image.malformed"), "The image is not whole: it cannot be added.")
	case ReasonPixels:
		return refusal(reason, uimsg.Make("termupdate.conversation.image.pixels"), "The image has too many pixels to be added.")
	}
	s.lock.Lock()
	defer s.lock.Unlock()
	dir := s.dirOf(blockId)
	if err := s.ensureDir(dir); err != nil {
		return refusal(ReasonUnavailable, uimsg.Make("termupdate.conversation.image.unavailable"), "The image cannot be kept for this terminal.")
	}
	if len(s.listLocked(dir)) >= MaxPerBlock {
		s.sweepLocked()
		if err := s.ensureDir(dir); err != nil {
			return refusal(ReasonUnavailable, uimsg.Make("termupdate.conversation.image.unavailable"), "The image cannot be kept for this terminal.")
		}
	}
	if len(s.listLocked(dir)) >= MaxPerBlock {
		return refusal(ReasonTooMany, uimsg.Make("termupdate.conversation.image.toomanywaiting"), "Too many images are waiting for this terminal.")
	}
	raw := make([]byte, 16)
	if _, err := rand.Read(raw); err != nil {
		return refusal(ReasonUnavailable, uimsg.Make("termupdate.conversation.image.unavailable"), "The image cannot be kept for this terminal.")
	}
	id := hex.EncodeToString(raw)
	path := filepath.Join(dir, id+extensions[mime])
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, fileMode)
	if err != nil {
		return refusal(ReasonUnavailable, uimsg.Make("termupdate.conversation.image.unavailable"), "The image cannot be kept for this terminal.")
	}
	_, werr := f.Write(data)
	cerr := f.Close()
	if werr != nil || cerr != nil {
		os.Remove(path)
		return refusal(ReasonUnavailable, uimsg.Make("termupdate.conversation.image.unavailable"), "The image cannot be kept for this terminal.")
	}
	return StageResult{Result: StatusStaged, Id: id, Mime: mime, Bytes: len(data), Width: w, Height: h}
}

// ensureDir makes the root and the terminal's folder private to the user, whatever the umask said.
func (s *Store) ensureDir(dir string) error {
	for _, d := range []string{s.root, dir} {
		if err := os.MkdirAll(d, dirMode); err != nil {
			return err
		}
		info, err := os.Lstat(d)
		if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
			return os.ErrInvalid
		}
		if runtime.GOOS != "windows" && info.Mode().Perm() != dirMode {
			if err := os.Chmod(d, dirMode); err != nil {
				return err
			}
		}
	}
	return nil
}

func (s *Store) listLocked(dir string) []os.DirEntry {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	return entries
}

// PathOf is the path of the copy id of blockId, for the agent's prompt. It is built here from the folder and the id, and
// found only as a regular file that is not a link: an id that is not one of ours, a copy that is gone, or one that was
// replaced by a link is not found.
func (s *Store) PathOf(blockId string, id string) (string, bool) {
	if !ValidBlock(blockId) || !ValidId(id) {
		return "", false
	}
	dir := s.dirOf(blockId)
	for _, ext := range extensions {
		path := filepath.Join(dir, id+ext)
		info, err := os.Lstat(path)
		if err != nil || !info.Mode().IsRegular() {
			continue
		}
		return path, true
	}
	return "", false
}

// Read gives the copy id of blockId back to a window that shows its draft, with its type; nil when it is not there.
func (s *Store) Read(blockId string, id string) ([]byte, string) {
	path, ok := s.PathOf(blockId, id)
	if !ok {
		return nil, ""
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, ""
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, MaxBytes+1))
	if err != nil || len(data) > MaxBytes {
		return nil, ""
	}
	mime, _, _, reason := inspect(data)
	if reason != "" {
		return nil, ""
	}
	return data, mime
}

// Drop deletes the copy id of blockId, if it is there, unless the terminal's draft names it still: another window may show it.
func (s *Store) Drop(blockId string, id string) {
	if !ValidBlock(blockId) || !ValidId(id) {
		return
	}
	s.lock.Lock()
	defer s.lock.Unlock()
	if s.keptLocked(blockId, id) {
		return
	}
	dir := s.dirOf(blockId)
	for _, ext := range extensions {
		os.Remove(filepath.Join(dir, id+ext))
	}
	os.Remove(dir)
}

// DropBlock deletes every copy of blockId: its terminal closed.
func (s *Store) DropBlock(blockId string) {
	if !ValidBlock(blockId) {
		return
	}
	s.lock.Lock()
	defer s.lock.Unlock()
	os.RemoveAll(s.dirOf(blockId))
}

// MarkSent notes that the message holding these copies was typed: from now on they are kept SentKeep, not SweepAge.
func (s *Store) MarkSent(blockId string, ids []string) {
	if !ValidBlock(blockId) {
		return
	}
	s.lock.Lock()
	defer s.lock.Unlock()
	now := s.now()
	for _, id := range ids {
		if path, ok := s.PathOf(blockId, id); ok {
			s.sent[path] = now
		}
	}
}

// Sweep deletes the copies older than SweepAge and those of a message typed more than SentKeep ago, and the folders it
// empties: the ones of terminals closed while wavesrv was not running, or whose draft nobody came back to. It returns how
// many copies it deleted.
func (s *Store) Sweep() int {
	s.lock.Lock()
	defer s.lock.Unlock()
	return s.sweepLocked()
}

// SweepLoop sweeps at each tick of `every` until stop is closed; a nil stop never ends. It does not sweep when it starts: the
// caller sweeps once, then hands the rest to the loop.
func (s *Store) SweepLoop(stop <-chan struct{}, every time.Duration) {
	ticker := time.NewTicker(every)
	defer ticker.Stop()
	for {
		select {
		case <-stop:
			return
		case <-ticker.C:
			s.Sweep()
		}
	}
}

func (s *Store) sweepLocked() int {
	blocks, err := os.ReadDir(s.root)
	if err != nil {
		return 0
	}
	now := s.now()
	cutoff := now.Add(-SweepAge)
	removed := 0
	for path := range s.sent {
		if _, err := os.Lstat(path); err != nil {
			delete(s.sent, path)
		}
	}
	for _, b := range blocks {
		dir := filepath.Join(s.root, b.Name())
		info, err := os.Lstat(dir)
		if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
			continue
		}
		for _, e := range s.listLocked(dir) {
			fi, err := e.Info()
			if err != nil || fi.Mode()&os.ModeSymlink != 0 || !fi.Mode().IsRegular() {
				os.Remove(filepath.Join(dir, e.Name()))
				continue
			}
			if s.keptLocked(b.Name(), strings.TrimSuffix(e.Name(), filepath.Ext(e.Name()))) {
				continue
			}
			path := filepath.Join(dir, e.Name())
			sentAt, sent := s.sent[path]
			if fi.ModTime().Before(cutoff) || (sent && now.Sub(sentAt) >= SentKeep) {
				if os.Remove(path) == nil {
					delete(s.sent, path)
					removed++
				}
			}
		}
		os.Remove(dir)
	}
	return removed
}

// inspect tells what the bytes are, never decoding their pixels, in three layers that each refuse on their own: the type the
// signature gives (sniffedType: only the raster types), the size the header claims (headerSize: a decoder that reads the
// header and nothing after it), and that the file ends as its type says (wholeFile).
func inspect(data []byte) (mime string, w int, h int, reason string) {
	mime, ok := sniffedType(data)
	if !ok {
		return "", 0, 0, ReasonNotImage
	}
	w, h, ok = headerSize(data)
	if !ok {
		return "", 0, 0, ReasonMalformed
	}
	if w > MaxSide || h > MaxSide || int64(w)*int64(h) > MaxPixels {
		return "", 0, 0, ReasonPixels
	}
	if !wholeFile(mime, data) {
		return "", 0, 0, ReasonMalformed
	}
	return mime, w, h, ""
}

// sniffedType is the type the first bytes give, and whether it is one the store keeps.
func sniffedType(data []byte) (string, bool) {
	head := data
	if len(head) > 512 {
		head = head[:512]
	}
	mime := http.DetectContentType(head)
	_, ok := extensions[mime]
	return mime, ok
}

// headerSize is the size the header claims, read by the decoder of its format without decoding a pixel.
func headerSize(data []byte) (int, int, bool) {
	cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width <= 0 || cfg.Height <= 0 {
		return 0, 0, false
	}
	return cfg.Width, cfg.Height, true
}

// wholeFile checks that the file ends as its type does, from the bytes alone: a truncated file or one with another file's
// head and nothing behind it is not whole.
func wholeFile(mime string, data []byte) bool {
	switch mime {
	case "image/png":
		return wholePng(data)
	case "image/jpeg":
		trimmed := bytes.TrimRight(data, "\x00")
		return len(trimmed) >= 4 && trimmed[0] == 0xff && trimmed[1] == 0xd8 && trimmed[len(trimmed)-2] == 0xff && trimmed[len(trimmed)-1] == 0xd9
	case "image/gif":
		return len(data) > 0 && data[len(data)-1] == 0x3b
	case "image/webp":
		if len(data) < 12 {
			return false
		}
		size := int64(binary.LittleEndian.Uint32(data[4:8])) + 8
		return size == int64(len(data)) || size+1 == int64(len(data))
	}
	return false
}

// wholePng walks the chunks by their lengths, without reading what they hold: the file starts with IHDR and ends exactly
// with IEND.
func wholePng(data []byte) bool {
	const signature = 8
	pos := signature
	first := true
	for pos+12 <= len(data) {
		length := int64(binary.BigEndian.Uint32(data[pos : pos+4]))
		kind := string(data[pos+4 : pos+8])
		if first && kind != "IHDR" {
			return false
		}
		first = false
		next := int64(pos) + 12 + length
		if next > int64(len(data)) {
			return false
		}
		if kind == "IEND" {
			return length == 0 && next == int64(len(data))
		}
		pos = int(next)
	}
	return false
}
