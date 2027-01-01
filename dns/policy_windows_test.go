package main

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"golang.org/x/sys/windows"
)

func TestPolicyReadSharingViolation(t *testing.T) {
	path := filepath.Join(t.TempDir(), "exceptions.txt")
	if err := os.WriteFile(path, []byte("ads.publisher.org\n"), 0600); err != nil {
		t.Fatal(err)
	}
	// Simulate two failed opens, then use the real snapshot reader. Do not
	// depend on scheduling a writer during a particular backoff interval.
	attempts := 0
	in, err := policyRead(path, func(name string) (*os.File, error) {
		attempts++
		if attempts <= 2 {
			return nil, &os.PathError{Op: "open", Path: name, Err: windows.ERROR_SHARING_VIOLATION}
		}
		return openPolicySnapshot(name)
	})
	if in != nil {
		defer in.Close()
	}
	if err != nil || in == nil || attempts != 3 {
		t.Fatalf("transient lock: attempts=%d, err=%v", attempts, err)
	}
	for _, tc := range []struct {
		err  error
		want int
	}{{windows.ERROR_SHARING_VIOLATION, 8}, {windows.ERROR_ACCESS_DENIED, 1}, {badPolicy, 1}} {
		attempts = 0
		_, err := policyRead(path, func(string) (os.FileInfo, error) {
			attempts++
			return nil, tc.err
		})
		if attempts != tc.want || !errors.Is(err, tc.err) {
			t.Fatalf("%v: attempts=%d, err=%v", tc.err, attempts, err)
		}
	}
}
