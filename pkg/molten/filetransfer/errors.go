// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package filetransfer

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
)

// stepError is what stopped an entry: a code the panel words, the path it is about and the cause.
type stepError struct {
	code string
	path string
	err  error
}

func (e *stepError) Error() string {
	if e.path == "" {
		return e.err.Error()
	}
	return fmt.Sprintf("%s: %s", e.path, e.err.Error())
}

func (e *stepError) Unwrap() error {
	return e.err
}

// clashError: the name was free when the entry was planned and is taken now, or was held by an old entry when the entry
// was planned and is held by the operation's own work now (code CodeSameOperation). Nothing was overwritten.
type clashError struct {
	path string
	kind string
	code string
}

func (e *clashError) Error() string {
	return fmt.Sprintf("%s appeared while the entry was being written", e.path)
}

func codeOf(err error) string {
	switch {
	case err == nil:
		return ""
	case errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded):
		return CodeCanceled
	case errors.Is(err, fs.ErrPermission):
		return CodePermission
	case isNoSpace(err):
		return CodeDiskFull
	case isReadOnlyFS(err):
		return CodeReadOnly
	case isNameTooLong(err):
		return CodeNameTooLong
	case errors.Is(err, fs.ErrNotExist):
		return CodeMissing
	}
	return CodeIO
}

// pathOf is the path an operating system error names.
func pathOf(err error, fallback string) string {
	var pathErr *fs.PathError
	if errors.As(err, &pathErr) && pathErr.Path != "" {
		return pathErr.Path
	}
	var linkErr *os.LinkError
	if errors.As(err, &linkErr) && linkErr.Old != "" {
		return linkErr.Old
	}
	return fallback
}

// wrap gives a plain error its code and path; an error that has them already is left as it is.
func wrap(path string, err error) error {
	if err == nil {
		return nil
	}
	var step *stepError
	if errors.As(err, &step) {
		return err
	}
	var clash *clashError
	if errors.As(err, &clash) {
		return err
	}
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return err
	}
	return &stepError{code: codeOf(err), path: pathOf(err, path), err: err}
}

func failWith(code string, path string, format string, args ...any) error {
	return &stepError{code: code, path: path, err: fmt.Errorf(format, args...)}
}

func refuseWith(code string, path string, format string, args ...any) *refusal {
	return &refusal{code: code, path: path, message: fmt.Sprintf(format, args...)}
}

func isCanceled(err error) bool {
	return errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded)
}
