package main

import (
	"bytes"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

func saveManifest(path string, data []byte) error {
	if st, err := os.Lstat(path); err == nil {
		if !st.Mode().IsRegular() {
			return errors.New("expected local Zap manifest file")
		}
		if st.Size() == int64(len(data)) {
			if old, err := os.ReadFile(path); err == nil && bytes.Equal(old, data) {
				return nil
			}
		}
	} else if !os.IsNotExist(err) {
		return err
	}
	temp, err := os.CreateTemp(filepath.Dir(path), ".zap-manifest-")
	if err != nil {
		return err
	}
	defer os.Remove(temp.Name())
	if n, err := temp.Write(data); err != nil || n != len(data) {
		temp.Close()
		return io.ErrShortWrite
	}
	if err := temp.Close(); err != nil {
		return err
	}
	return os.Rename(temp.Name(), path)
}

func registerHost(r nativeRegistration, path string, remove bool) error {
	access := uint32(registry.QUERY_VALUE | registry.SET_VALUE)
	var key registry.Key
	var err error
	if remove {
		key, err = registry.OpenKey(registry.CURRENT_USER, r.registry, access)
		if err == registry.ErrNotExist {
			return nil
		}
	} else {
		key, _, err = registry.CreateKey(registry.CURRENT_USER, r.registry, access)
	}
	if err != nil {
		return err
	}
	defer key.Close()
	current, kind, err := key.GetStringValue("")
	if err != nil && err != registry.ErrNotExist {
		return err
	}
	if err == nil && (kind != registry.SZ || !strings.EqualFold(current, path)) {
		return errors.New("another native messaging registration already uses Zap's name")
	}
	if remove {
		if err == registry.ErrNotExist {
			return nil
		}
		return key.DeleteValue("")
	}
	if err == nil {
		return nil
	}
	if err := key.SetStringValue("", path); err != nil {
		return err
	}
	current, kind, err = key.GetStringValue("")
	if err != nil || kind != registry.SZ || current != path {
		return errors.New("could not confirm browser registration")
	}
	return nil
}

func browserBridge(remove bool) error {
	if windows.GetCurrentProcessToken().IsElevated() {
		return errors.New("start as an ordinary user")
	}
	local, err := windows.KnownFolderPath(windows.FOLDERID_LocalAppData, 0)
	if err != nil {
		return err
	}
	dir := filepath.Join(local, "Zap", "DNS")
	var worker string
	if !remove {
		file, path, err := trustedWorker()
		if err != nil {
			return err
		}
		defer file.Close()
		worker = path
		if err := os.MkdirAll(dir, 0700); err != nil {
			return err
		}
	}
	var result error
	for _, r := range browserHosts {
		path := filepath.Join(dir, r.file)
		if !remove {
			data, err := manifestFor(worker, r.firefox)
			if err != nil {
				return err
			}
			if err := saveManifest(path, data); err != nil {
				return err
			}
		}
		result = errors.Join(result, registerHost(r, path, remove))
	}
	if remove && result == nil {
		for _, r := range browserHosts {
			if err := os.Remove(filepath.Join(dir, r.file)); err != nil && !os.IsNotExist(err) {
				result = errors.Join(result, err)
			}
		}
	}
	return result
}
