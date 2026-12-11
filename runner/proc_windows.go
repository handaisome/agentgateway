//go:build windows

package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"unsafe"
)

// validateSandbox: only Linux has the namespace sandbox.
func validateSandbox(sandbox bool) error {
	if sandbox {
		return fmt.Errorf("sandbox is only supported on Linux")
	}
	return nil
}

// prepareCommand starts the adapter in its own console process group. Tree
// termination is handled by a Job Object after Start (see newProcessHandle).
func prepareCommand(cmd *exec.Cmd, _ bool) {
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: createNewProcessGroup}
}

const (
	createNewProcessGroup = 0x00000200

	jobObjectExtendedLimitInformationClass = 9
	jobObjectLimitKillOnJobClose           = 0x00002000

	processTerminate = 0x0001
	processSetQuota  = 0x0100
)

var (
	kernel32                     = syscall.NewLazyDLL("kernel32.dll")
	procCreateJobObjectW         = kernel32.NewProc("CreateJobObjectW")
	procSetInformationJobObject  = kernel32.NewProc("SetInformationJobObject")
	procAssignProcessToJobObject = kernel32.NewProc("AssignProcessToJobObject")
	procTerminateJobObject       = kernel32.NewProc("TerminateJobObject")
)

// Layouts mirror the win32 JOBOBJECT_* structs; Go's natural alignment matches
// the 64-bit ABI (same as windows-sys).
type jobObjectBasicLimitInformation struct {
	PerProcessUserTimeLimit int64
	PerJobUserTimeLimit     int64
	LimitFlags              uint32
	MinimumWorkingSetSize   uintptr
	MaximumWorkingSetSize   uintptr
	ActiveProcessLimit      uint32
	Affinity                uintptr
	PriorityClass           uint32
	SchedulingClass         uint32
}

type ioCounters struct {
	ReadOperationCount  uint64
	WriteOperationCount uint64
	OtherOperationCount uint64
	ReadTransferCount   uint64
	WriteTransferCount  uint64
	OtherTransferCount  uint64
}

type jobObjectExtendedLimitInformation struct {
	BasicLimitInformation jobObjectBasicLimitInformation
	IoInfo                ioCounters
	ProcessMemoryLimit    uintptr
	JobMemoryLimit        uintptr
	PeakProcessMemoryUsed uintptr
	PeakJobMemoryUsed     uintptr
}

type processHandle struct {
	cmd *exec.Cmd
	job syscall.Handle
}

// newProcessHandle puts the started process into a Job Object with
// KILL_ON_JOB_CLOSE, which kills the whole tree on cancellation, timeout or a
// runner crash (the Windows stand-in for SIGKILL(-pgid) + Pdeathsig).
// Best effort: if the job cannot be created (e.g. nested-job restrictions), the
// handle falls back to killing the direct child only.
func newProcessHandle(cmd *exec.Cmd) *processHandle {
	h := &processHandle{cmd: cmd}
	if cmd.Process == nil {
		return h
	}
	raw, _, _ := procCreateJobObjectW.Call(0, 0)
	if raw == 0 {
		return h
	}
	job := syscall.Handle(raw)
	info := jobObjectExtendedLimitInformation{}
	info.BasicLimitInformation.LimitFlags = jobObjectLimitKillOnJobClose
	procSetInformationJobObject.Call(
		raw,
		jobObjectExtendedLimitInformationClass,
		uintptr(unsafe.Pointer(&info)),
		unsafe.Sizeof(info),
	)
	proc, err := syscall.OpenProcess(processTerminate|processSetQuota, false, uint32(cmd.Process.Pid))
	if err != nil {
		syscall.CloseHandle(job)
		return h
	}
	defer syscall.CloseHandle(proc)
	if ok, _, _ := procAssignProcessToJobObject.Call(raw, uintptr(proc)); ok == 0 {
		syscall.CloseHandle(job)
		return h
	}
	h.job = job
	return h
}

func (h *processHandle) terminate() {
	if h.job != 0 {
		procTerminateJobObject.Call(uintptr(h.job), 1)
		return
	}
	if h.cmd.Process != nil {
		_ = h.cmd.Process.Kill()
	}
}

func (h *processHandle) release() {
	if h.job != 0 {
		syscall.CloseHandle(h.job)
		h.job = 0
	}
}

// shutdownSignals: SIGTERM is not delivered on Windows; Ctrl+C is.
func shutdownSignals() []os.Signal { return []os.Signal{os.Interrupt} }

// adaptArgv: npm-installed CLIs are often `claude.cmd` shims, which
// CreateProcess cannot start directly. Run them through cmd.exe /c.
func adaptArgv(argv []string) []string {
	if len(argv) == 0 {
		return argv
	}
	switch strings.ToLower(filepath.Ext(argv[0])) {
	case ".cmd", ".bat":
		comspec := os.Getenv("COMSPEC")
		if comspec == "" {
			comspec = "cmd.exe"
		}
		out := make([]string, 0, len(argv)+2)
		out = append(out, comspec, "/c", argv[0])
		return append(out, argv[1:]...)
	default:
		return argv
	}
}
