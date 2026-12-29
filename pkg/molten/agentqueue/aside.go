// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentqueue

import (
	"bytes"
	"encoding/json"
)

// Aside is what the store made of a queue file it could not read (FR-MC-057): it kept the file under another name, so
// nothing it held is overwritten, and the queue started empty. The runner tells the developer once, through Brokk.
type Aside struct {
	// File is where the unreadable file was kept.
	File string
	// Count is how many of the launches that stood in the queue (waiting, starting or held for the developer) could be
	// read back from it; a launch that had started is not counted, its agent is at work or done.
	Count int
	// Partial: the file ended or broke before its launches were all read, so it may have held more than Count. Count 0
	// with Partial is a file whose launches could not be read at all.
	Partial bool
}

// asideOf is what a file that could not be read is worth telling about: false for a file that held nothing waiting (an
// empty one, or one that read to its end with no launch standing in the queue), since nothing was set aside. readErr is
// why the file could not be read at all, nil when its bytes are in data.
func asideOf(file string, data []byte, readErr error) (Aside, bool) {
	if readErr != nil {
		return Aside{File: file, Partial: true}, true
	}
	if len(bytes.TrimSpace(data)) == 0 {
		return Aside{}, false
	}
	count, partial := countQueued(data)
	if count == 0 && !partial {
		return Aside{}, false
	}
	return Aside{File: file, Count: count, Partial: partial}, true
}

// countQueued reads a queue file launch by launch as far as the file lets it: a file cut short or broken in the middle
// still gives the launches before the break. partial is true when the read stopped before the file's end.
func countQueued(data []byte) (count int, partial bool) {
	dec := json.NewDecoder(bytes.NewReader(data))
	if tok, err := dec.Token(); err != nil || tok != json.Delim('{') {
		return 0, true
	}
	for dec.More() {
		key, err := dec.Token()
		name, ok := key.(string)
		if err != nil || !ok {
			return count, true
		}
		if name != "launches" {
			var skipped json.RawMessage
			if dec.Decode(&skipped) != nil {
				return count, true
			}
			continue
		}
		opening, err := dec.Token()
		if err != nil {
			return count, true
		}
		if opening == nil {
			continue
		}
		if opening != json.Delim('[') {
			return count, true
		}
		for dec.More() {
			var raw json.RawMessage
			if dec.Decode(&raw) != nil {
				return count, true
			}
			// A launch whose state cannot be read was a launch all the same: it counts.
			var launch struct {
				State string `json:"state"`
			}
			if json.Unmarshal(raw, &launch) != nil || launch.State != StateStarted {
				count++
			}
		}
		if _, err := dec.Token(); err != nil {
			return count, true
		}
	}
	if _, err := dec.Token(); err != nil {
		return count, true
	}
	return count, false
}
