//go:build windows

package main

import "testing"

func TestAdaptArgvWrapsCmdShim(t *testing.T) {
	got := adaptArgv([]string{`C:\npm\claude.cmd`, "-p", "hi"})
	if len(got) != 5 {
		t.Fatalf("want 5 argv entries, got %d: %v", len(got), got)
	}
	if got[1] != "/c" || got[2] != `C:\npm\claude.cmd` {
		t.Fatalf("cmd shim not wrapped through COMSPEC /c: %v", got)
	}
}

func TestAdaptArgvKeepsExe(t *testing.T) {
	got := adaptArgv([]string{`C:\bin\claude.exe`, "-p", "hi"})
	if len(got) != 3 || got[0] != `C:\bin\claude.exe` {
		t.Fatalf("exe argv should be untouched: %v", got)
	}
}

func TestValidateSandboxRejected(t *testing.T) {
	if err := validateSandbox(true); err == nil {
		t.Fatal("sandbox must be rejected on windows")
	}
}
