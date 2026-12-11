//go:build unix && !linux

package main

import (
	"fmt"
	"os"
	"os/exec"
	"syscall"
)

// validateSandbox: only Linux has the namespace sandbox.
func validateSandbox(sandbox bool) error {
	if sandbox {
		return fmt.Errorf("sandbox is only supported on Linux")
	}
	return nil
}

// prepareCommand isolates the adapter in its own process group so cancellation
// can SIGKILL the whole tree. Pdeathsig/namespaces are Linux-only, so on the
// other Unixes a runner crash may leave adapter children behind.
func prepareCommand(cmd *exec.Cmd, _ bool) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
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
