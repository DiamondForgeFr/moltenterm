// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build linux

package resources

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

// #2766: Linux, with the files of /proc given by the test.

func fakeProc(files map[string]string) func(string) ([]byte, error) {
	return func(path string) ([]byte, error) {
		if text, ok := files[path]; ok {
			return []byte(text), nil
		}
		return nil, os.ErrNotExist
	}
}

func TestLinuxPressureComesFromThePressureStallFiles(t *testing.T) {
	t.Parallel()
	files := map[string]string{
		pressureMemoryFile: "some avg10=12.50 avg60=3.00 avg300=1.00 total=42\nfull avg10=2.00 avg60=0.50 avg300=0.10 total=7\n",
		pressureCpuFile:    "some avg10=64.00 avg60=30.00 avg300=10.00 total=9\n",
	}
	p := linuxPlatform{read: fakeProc(files)}
	if got := p.memoryPressure(); got != PressureWarn {
		t.Errorf("memory stalled 12.5%% of the time: %q", got)
	}
	if got, ok := p.cpuPressure(); !ok || got != 64 {
		t.Errorf("the processor pressure: %v %v", got, ok)
	}
	files[pressureMemoryFile] = "some avg10=0.00 avg60=0.00 avg300=0.00 total=0\n"
	if got := p.memoryPressure(); got != PressureNormal {
		t.Errorf("no stall: %q", got)
	}
	files[pressureMemoryFile] = "some avg10=55.00 avg60=30.00 avg300=10.00 total=9\n"
	if got := p.memoryPressure(); got != PressureCritical {
		t.Errorf("thrashing: %q", got)
	}
}

// A kernel without pressure-stall information (no /proc/pressure, or psi=0 at boot) says unknown, never normal.
func TestLinuxWithoutPressureStallInformationIsUnknown(t *testing.T) {
	t.Parallel()
	p := linuxPlatform{read: fakeProc(nil)}
	if got := p.memoryPressure(); got != PressureUnknown {
		t.Errorf("no /proc/pressure: %q", got)
	}
	if _, ok := p.cpuPressure(); ok {
		t.Error("no /proc/pressure: no processor pressure")
	}
	refused := linuxPlatform{read: func(string) ([]byte, error) { return nil, errors.New("operation not supported") }}
	if got := refused.memoryPressure(); got != PressureUnknown {
		t.Errorf("a file that cannot be read: %q", got)
	}
	garbled := linuxPlatform{read: fakeProc(map[string]string{pressureMemoryFile: "psi is off\n", pressureCpuFile: ""})}
	if got := garbled.memoryPressure(); got != PressureUnknown {
		t.Errorf("a file with no figure: %q", got)
	}
	if _, ok := garbled.cpuPressure(); ok {
		t.Error("an empty file: no processor pressure")
	}
}

func TestLinuxHasNoPerformanceCoresAndIsSupported(t *testing.T) {
	t.Parallel()
	p := linuxPlatform{read: fakeProc(nil)}
	if p.name() != "linux" || !p.supported() || p.performanceCores() != 0 {
		t.Errorf("linux: %q %v %d", p.name(), p.supported(), p.performanceCores())
	}
}

// The memory available is the kernel's own MemAvailable, which counts what can be reclaimed: gopsutil reads it, from the
// folder HOST_PROC names.
func TestLinuxMemoryAvailableIsMemAvailable(t *testing.T) {
	serialTest(t, "HOST_PROC points the memory library at a fixture")
	dir := t.TempDir()
	meminfo := "MemTotal:        8000000 kB\nMemFree:          500000 kB\nMemAvailable:    5000000 kB\nBuffers:          100000 kB\nCached:          2000000 kB\nSwapTotal:       2000000 kB\nSwapFree:        1500000 kB\n"
	if err := os.WriteFile(filepath.Join(dir, "meminfo"), []byte(meminfo), 0644); err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOST_PROC", dir)
	total, available, ok := systemMemory()
	if !ok || total != 8000000*1024 || available != 5000000*1024 {
		t.Errorf("MemTotal and MemAvailable: %d %d %v", total, available, ok)
	}
}

func TestLinuxSystemPlatformReadsTheKernel(t *testing.T) {
	t.Parallel()
	p := systemPlatform()
	if _, _, ok := p.loadAverage(); !ok {
		t.Error("the load average of this computer")
	}
	if times, ok := p.cpuTimes(); !ok || times.total <= 0 || times.busy < 0 || times.busy > times.total {
		t.Errorf("the processors' time of this computer: %+v %v", times, ok)
	}
	switch got := p.memoryPressure(); got {
	case PressureNormal, PressureWarn, PressureCritical, PressureUnknown:
	default:
		t.Errorf("a pressure that is no pressure: %q", got)
	}
}
