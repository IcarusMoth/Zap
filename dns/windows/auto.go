package main

import (
	_ "embed"
	"errors"
	"regexp"
	"strings"
)

//go:embed automatic.ps1
var automaticScript string

//go:embed enroll.ps1
var enrollmentScript string

var sidPattern = regexp.MustCompile(`^S-1-(5-21|12-1)(-[0-9]{1,10}){4}$`)
var digestPattern = regexp.MustCompile(`^[0-9a-f]{64}$`)

// No commands, paths, process identifiers or DNS settings are supplied by
// the task caller. The fixed action independently reads the current adapter
// and validates the foreground user's manager and worker before applying.
func automaticCommand(sid, worker, manager string) (string, error) {
	if !sidPattern.MatchString(sid) || !digestPattern.MatchString(worker) || !digestPattern.MatchString(manager) {
		return "", errors.New("invalid enrollment identity")
	}
	body := "$enrolledSID = '" + sid + "'; $managerHash = '" + manager + "'; $workerHash = '" + worker + "';\n" +
		inspectScript + "\n" + automaticScript + "\n" + guardScript
	if len(body) > 24000 || strings.ContainsAny(body, "\x00\"") || strings.Contains(strings.ToLower(body), "$(arg") {
		return "", errors.New("invalid automatic task command")
	}
	return body, nil
}

func enrollmentCommand(sid, worker, manager string, remove bool) (string, error) {
	body, err := automaticCommand(sid, worker, manager)
	if err != nil {
		return "", err
	}
	mode := "$false"
	if remove {
		mode = "$true"
		body = ""
	}
	cmd := "$enrolledSID = '" + sid + "'; $removeOnly = " + mode + "; $body = '" + strings.ReplaceAll(body, "'", "''") + "';\n" + enrollmentScript
	if len(cmd) > 28000 || strings.ContainsAny(cmd, "\x00\"") {
		return "", errors.New("invalid enrollment command")
	}
	return cmd, nil
}
