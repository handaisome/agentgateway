//go:build linux

package main

import (
	"os"
	"os/exec"
	"syscall"
)

// validateSandbox: Linux is the only platform with the namespace sandbox.
func validateSandbox(sandbox bool) error { return nil }

// prepareCommand isolates the adapter in its own process group so that
// cancellation can SIGKILL the whole tree. sandbox=true additionally enters
// new mount/pid/ipc/uts namespaces (network stays shared so CLI agents can
// reach model APIs); namespace creation needs CAP_SYS_ADMIN.
func prepareCommand(cmd *exec.Cmd, sandbox bool) {
	attrs := &syscall.SysProcAttr{Setpgid: true}
	if sandbox {
		attrs.Cloneflags = syscall.CLONE_NEWNS | syscall.CLONE_NEWPID | syscall.CLONE_NEWIPC | syscall.CLONE_NEWUTS
		attrs.Pdeathsig = syscall.SIGKILL
	}
	cmd.SysProcAttr = attrs
}

type processHandle struct{ cmd *exec.Cmd }

func newProcessHandle(cmd *exec.Cmd) *processHandle { return &processHandle{cmd: cmd} }

func (h *processHandle) terminate() {
	if h.cmd.Process == nil {
		return
	}
	_ = syscall.Kill(-h.cmd.Process.Pid, syscall.SIGKILL)
}

func (h *processHandle) release() {}

func shutdownSignals() []os.Signal { return []os.Signal{os.Interrupt, syscall.SIGTERM} }

// adaptArgv is a no-op on Unix.
func adaptArgv(argv []string) []string { return argv }
