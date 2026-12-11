//go:build unix && !linux

package main

import (
	"reflect"
	"testing"
)

func TestAdaptArgvIdentityOnUnix(t *testing.T) {
	in := []string{"/usr/local/bin/claude", "-p", "hi"}
	if got := adaptArgv(in); !reflect.DeepEqual(got, in) {
		t.Fatalf("argv should be untouched on unix: %v", got)
	}
}

func TestValidateSandboxRejected(t *testing.T) {
	if err := validateSandbox(true); err == nil {
		t.Fatal("sandbox must be rejected outside Linux")
	}
}
