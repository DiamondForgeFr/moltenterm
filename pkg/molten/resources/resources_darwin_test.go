// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build darwin

package resources

import (
	"errors"
	"testing"
)

// #2766: macOS, with the kernel's answers given by the test.

func fakeSysctl(values map[string]uint32) func(string) (uint32, error) {
	return func(name string) (uint32, error) {
		if value, ok := values[name]; ok {
			return value, nil
		}
		return 0, errors.New("no such sysctl: " + name)
	}
}

func TestDarwinPerformanceCores(t *testing.T) {
	t.Parallel()
	appleSilicon := darwinPlatform{sysctl: fakeSysctl(map[string]uint32{sysctlPerformanceCores: 8})}
	if got := appleSilicon.performanceCores(); got != 8 {
		t.Errorf("performance cores of an Apple silicon chip: %d", got)
	}
	intel := darwinPlatform{sysctl: fakeSysctl(nil)}
	if got := intel.performanceCores(); got != 0 {
		t.Errorf("an Intel chip has no performance level: %d, so the logical cores stand in", got)
	}
}

func TestDarwinMemoryPressureLevels(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		level uint32
		want  string
	}{
		{1, PressureNormal},
		{2, PressureWarn},
		{4, PressureCritical},
		{0, PressureUnknown},
		{3, PressureUnknown},
		{8, PressureUnknown},
	} {
		p := darwinPlatform{sysctl: fakeSysctl(map[string]uint32{sysctlMemoryPressure: tc.level})}
		if got := p.memoryPressure(); got != tc.want {
			t.Errorf("level %d: %q, want %q", tc.level, got, tc.want)
		}
	}
	if got := (darwinPlatform{sysctl: fakeSysctl(nil)}).memoryPressure(); got != PressureUnknown {
		t.Errorf("a level the kernel did not give is unknown, never normal: %q", got)
	}
}

func TestDarwinIsASupportedSystemWithoutProcessorPressure(t *testing.T) {
	t.Parallel()
	p := darwinPlatform{sysctl: fakeSysctl(nil)}
	if p.name() != "darwin" || !p.supported() {
		t.Errorf("darwin: %q %v", p.name(), p.supported())
	}
	if _, ok := p.cpuPressure(); ok {
		t.Error("the kernel has no processor pressure")
	}
}

func TestDarwinSystemPlatformReadsTheKernel(t *testing.T) {
	t.Parallel()
	p := systemPlatform()
	if cores := p.performanceCores(); cores < 0 {
		t.Errorf("performance cores: %d", cores)
	}
	switch got := p.memoryPressure(); got {
	case PressureNormal, PressureWarn, PressureCritical:
	default:
		t.Errorf("the kernel of this computer gave no pressure level: %q", got)
	}
	if _, _, ok := p.loadAverage(); !ok {
		t.Error("the load average of this computer")
	}
	if times, ok := p.cpuTimes(); !ok || times.total <= 0 || times.busy < 0 || times.busy > times.total {
		t.Errorf("the processors' time of this computer: %+v %v", times, ok)
	}
}
