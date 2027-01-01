package main

import (
	"errors"
	"os"
	"time"

	"golang.org/x/sys/windows"
)

// A concurrent DNS reader may briefly hold the destination without delete
// sharing. Retry the same atomic replacement, never unlink the old policy.
func replaceSnapshot(tmp, path string) error {
	for delay := time.Millisecond; ; delay *= 2 {
		err := os.Rename(tmp, path)
		if delay > 64*time.Millisecond || (!errors.Is(err, windows.ERROR_ACCESS_DENIED) &&
			!errors.Is(err, windows.ERROR_SHARING_VIOLATION)) {
			return err
		}
		time.Sleep(delay)
	}
}

// Atomic replacement can briefly deny read sharing. Retry the entire
// snapshot check before scanning any rows, with at most 127 ms of backoff.
func policyRead[T any](path string, read func(string) (T, error)) (T, error) {
	for delay := time.Millisecond; ; delay *= 2 {
		value, err := read(path)
		if err == nil || delay > 64*time.Millisecond || !errors.Is(err, windows.ERROR_SHARING_VIOLATION) {
			return value, err
		}
		time.Sleep(delay)
	}
}

func lockBridge(path string) (*os.File, error) {
	f, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE, 0600)
	if err != nil {
		return nil, err
	}
	if err = windows.LockFileEx(windows.Handle(f.Fd()), windows.LOCKFILE_EXCLUSIVE_LOCK, 0, 1, 0, &windows.Overlapped{}); err != nil {
		f.Close()
		return nil, err
	}
	return f, nil
}
