//go:build !windows

package main

import (
	"golang.org/x/sys/unix"
	"os"
)

func replaceSnapshot(tmp, path string) error { return os.Rename(tmp, path) }

func policyRead[T any](path string, read func(string) (T, error)) (T, error) {
	return read(path)
}

func lockBridge(path string) (*os.File, error) {
	f, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE|unix.O_NOFOLLOW, 0600)
	if err != nil {
		return nil, err
	}
	if err = unix.Flock(int(f.Fd()), unix.LOCK_EX); err != nil {
		f.Close()
		return nil, err
	}
	return f, nil
}
