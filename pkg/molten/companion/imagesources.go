// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"bytes"
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten/termtext"
)

// How each agent's transcript holds a pasted image (#2455). The placeholder the user sees in a message is
// "[Image #N]"; each adapter says which image of the transcript N is.

var imagePlaceholderRegex = termtext.ImagePlaceholder

var (
	// Claude Code writes an image as a base64 block of the user's message; imagePasteIds numbers the message's images
	// as the placeholders do. When the image came from a file, a following meta record says its source.
	claudeImageMarkers     = [][]byte{imagePasteIdsMarker, []byte(`[Image: source:`)}
	claudeImageBlock       = []byte(`"type":"image"`)
	claudeToolResult       = []byte(`"tool_result"`)
	claudeImageSourceRegex = regexp.MustCompile(`^\[Image: source: (.+)\]$`)
)

func atoiSafe(s string) int {
	n, err := strconv.Atoi(s)
	if err != nil {
		return 0
	}
	return n
}

func containsAny(line []byte, markers [][]byte) bool {
	for _, marker := range markers {
		if bytes.Contains(line, marker) {
			return true
		}
	}
	return false
}

// dataURLBase64 is the base64 text of an image data URL.
func dataURLBase64(url string) (string, bool) {
	if !strings.HasPrefix(url, "data:image/") {
		return "", false
	}
	_, rest, ok := strings.Cut(url, ";base64,")
	if !ok || rest == "" {
		return "", false
	}
	return rest, true
}

// claudePasteIds reads a record's imagePasteIds, the numbers of the placeholders of its images in order.
func claudePasteIds(rec map[string]any) []int {
	var rtn []int
	for _, v := range arr(rec, "imagePasteIds") {
		if f, ok := v.(float64); ok && f >= 1 && f <= imageMaxN {
			rtn = append(rtn, int(f))
		} else {
			rtn = append(rtn, 0)
		}
	}
	return rtn
}

// claudeImageSources reads the paths of a meta record's "[Image: source: <path>]" blocks, in order.
func claudeImageSources(msg map[string]any) []string {
	var rtn []string
	for _, item := range arr(msg, "content") {
		block := asObj(item)
		if str(block, "type") != "text" {
			continue
		}
		if m := claudeImageSourceRegex.FindStringSubmatch(strings.TrimSpace(str(block, "text"))); m != nil {
			rtn = append(rtn, m[1])
		}
	}
	return rtn
}

// ImageRecord: a user record's imagePasteIds number its image blocks, in order. The meta record that follows it (its parentUuid
// is the record's uuid) names the file each image came from: the image of a record whose block is gone, or unreadable, is read
// from there. A record without imagePasteIds, written by an older Claude Code, numbers none. The pictures a tool gave the agent
// are most of what a transcript weighs: their lines are not parsed.
func (a *ClaudeAdapter) ImageRecord(line []byte) (imageRecord, bool) {
	if !containsAny(line, claudeImageMarkers) && (!bytes.Contains(line, claudeImageBlock) || bytes.Contains(line, claudeToolResult)) {
		return imageRecord{}, false
	}
	var rec map[string]any
	if json.Unmarshal(line, &rec) != nil || boolean(rec, "isSidechain") {
		return imageRecord{}, false
	}
	msg, numbered := obj(rec, "message"), rec
	if att := obj(rec, "attachment"); str(att, "type") == "queued_command" && len(arr(att, "prompt")) > 0 {
		// A message that waited in the queue during a turn.
		msg, numbered = map[string]any{"content": att["prompt"]}, att
	} else if str(rec, "type") != "user" {
		return imageRecord{}, false
	}
	if boolean(rec, "isMeta") {
		paths := claudeImageSources(msg)
		return imageRecord{sourceOf: str(rec, "parentUuid"), sources: paths}, len(paths) > 0
	}
	ids := claudePasteIds(numbered)
	rtn := imageRecord{at: parseTime(str(rec, "timestamp")), uuid: str(rec, "uuid"), unnumbered: len(ids) == 0}
	for _, item := range arr(msg, "content") {
		block := asObj(item)
		if str(block, "type") != "image" {
			continue
		}
		image := recordedImage{}
		if source := obj(block, "source"); str(source, "type") == "base64" {
			image.b64 = str(source, "data")
		}
		rtn.images = append(rtn.images, image)
	}
	for i, id := range ids {
		if i == len(rtn.images) {
			rtn.images = append(rtn.images, recordedImage{})
		}
		rtn.images[i].n = id
	}
	return rtn, len(rtn.images) > 0
}

// ImageRecord: Codex records an image inline, as an input_image of the model's copy of the user message, whose text
// before it names it ("<image name=[Image #N]>"), or as the image or local_image entry of the user message item, which
// come in the order of the message's placeholders. A local image is a path the rollout records.
func (a *CodexAdapter) ImageRecord(line []byte) (imageRecord, bool) {
	if !bytes.Contains(line, imageNamed) {
		return imageRecord{}, false
	}
	var rec map[string]any
	if json.Unmarshal(line, &rec) != nil {
		return imageRecord{}, false
	}
	payload := obj(rec, "payload")
	var images []recordedImage
	var labels []int
	switch str(rec, "type") {
	case "response_item":
		images, labels = codexModelImages(payload)
	case "event_msg":
		images, labels = codexEventImages(payload)
	}
	rtn := imageRecord{at: parseTime(str(rec, "timestamp"))}
	for i, label := range labels {
		if i < len(images) && (images[i].b64 != "" || images[i].path != "") {
			images[i].n = label
			rtn.images = append(rtn.images, images[i])
		}
	}
	return rtn, len(rtn.images) > 0
}

func codexImageValue(block map[string]any) string {
	if s := str(block, "image_url"); s != "" {
		return s
	}
	return str(obj(block, "image_url"), "url")
}

// codexModelImages: the images of a user message as the model got it, each with the number its opening text names.
func codexModelImages(payload map[string]any) ([]recordedImage, []int) {
	if str(payload, "type") != "message" || str(payload, "role") != "user" {
		return nil, nil
	}
	var images []recordedImage
	var labels []int
	label := 0
	for _, item := range arr(payload, "content") {
		block := asObj(item)
		switch str(block, "type") {
		case "input_text", "text":
			if text := str(block, "text"); strings.Contains(text, "<image") {
				if numbers := imageNumbers(text); len(numbers) > 0 {
					label = numbers[0]
				}
			}
		case "input_image":
			c := recordedImage{}
			if b64, ok := dataURLBase64(codexImageValue(block)); ok {
				c.b64 = b64
			}
			images = append(images, c)
			labels = append(labels, label)
			label = 0
		}
	}
	return images, labels
}

// codexEventImages: the images of a user message event, paired with the placeholders of its text in order.
func codexEventImages(payload map[string]any) ([]recordedImage, []int) {
	var text strings.Builder
	var images []recordedImage
	switch str(payload, "type") {
	case "user_message":
		text.WriteString(str(payload, "message"))
		var paths []any
		if v, ok := payload["local_images"].([]any); ok {
			paths = v
		}
		for _, p := range paths {
			if s, ok := p.(string); ok {
				images = append(images, recordedImage{path: s})
			}
		}
		if len(images) == 0 {
			if urls, ok := payload["images"].([]any); ok {
				for _, u := range urls {
					s, _ := u.(string)
					c := recordedImage{}
					if b64, ok := dataURLBase64(s); ok {
						c.b64 = b64
					}
					images = append(images, c)
				}
			}
		}
	case "item_completed":
		item := obj(payload, "item")
		if str(item, "type") != "UserMessage" {
			return nil, nil
		}
		for _, entry := range arr(item, "content") {
			block := asObj(entry)
			switch str(block, "type") {
			case "text", "input_text":
				text.WriteString(str(block, "text"))
				text.WriteString("\n")
			case "image", "input_image":
				c := recordedImage{}
				if b64, ok := dataURLBase64(codexImageValue(block)); ok {
					c.b64 = b64
				}
				images = append(images, c)
			case "local_image":
				images = append(images, recordedImage{path: str(block, "path")})
			}
		}
	}
	return images, imageNumbers(text.String())
}

// kimiPromptText is the user's text of a Kimi Code message with "[Image #N]" where it holds an image. Kimi's own
// placeholder is gone from the wire record (an image_url part stands in its place), so the companion numbers the
// session's images in order, and the images are counted the same way when one is read.
func kimiPromptText(content any, images *int) string {
	items, ok := content.([]any)
	if !ok {
		return kimiContentText(content)
	}
	var parts []string
	for _, item := range items {
		part := asObj(item)
		switch str(part, "type") {
		case "text":
			parts = append(parts, str(part, "text"))
		case "image_url":
			*images++
			parts = append(parts, fmt.Sprintf("[Image #%d]", *images))
		}
	}
	return strings.Join(parts, "\n")
}

func kimiImageURL(part map[string]any) string {
	if url := str(obj(part, "imageUrl"), "url"); url != "" {
		return url
	}
	return str(obj(part, "image_url"), "url")
}

var kimiImageMarkers = [][]byte{[]byte(`"image_url"`), []byte(`"imageUrl"`)}

// countsImages: a transcript larger than the companion reads whole was followed from its tail, so its numbers do not match:
// no image is given.
func (a *KimiAdapter) countsImages(size int64) bool {
	return size <= tailFullReadMax
}

// ImageRecord: the images of a message of the user's, whose numbers are their ranks in the session. Only a data URL is an
// image here; a kimi-file:// reference names a file in the daemon's own storage, which is not read.
func (a *KimiAdapter) ImageRecord(line []byte) (imageRecord, bool) {
	if len(line) > tailLineMax || !containsAny(line, kimiImageMarkers) {
		return imageRecord{}, false
	}
	var rec map[string]any
	if json.Unmarshal(line, &rec) != nil || str(rec, "type") != "context.append_message" {
		return imageRecord{}, false
	}
	msg := obj(rec, "message")
	if str(msg, "role") != "user" || str(obj(msg, "origin"), "kind") != "user" {
		return imageRecord{}, false
	}
	rtn := imageRecord{at: kimiRecordTime(rec)}
	for _, item := range arr(msg, "content") {
		part := asObj(item)
		if str(part, "type") != "image_url" {
			continue
		}
		b64, _ := dataURLBase64(kimiImageURL(part))
		rtn.images = append(rtn.images, recordedImage{b64: b64})
	}
	return rtn, len(rtn.images) > 0
}
