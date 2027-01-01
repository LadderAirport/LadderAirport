package control

import (
	"fmt"
	"sync"
	"testing"
)

func TestLogBufWriterSplitsLines(t *testing.T) {
	buf := NewLogBuf(10)
	w := buf.Writer("info")

	if _, err := w.Write([]byte("hel")); err != nil {
		t.Fatal(err)
	}
	if _, err := w.Write([]byte("lo\nwor")); err != nil {
		t.Fatal(err)
	}
	lines := buf.Tail(0)
	if len(lines) != 1 || lines[0].Message != "hello" {
		t.Fatalf("partial writes: %+v", lines)
	}

	if _, err := w.Write([]byte("ld\r\n\nlast\n")); err != nil {
		t.Fatal(err)
	}
	lines = buf.Tail(0)
	want := []string{"hello", "world", "last"}
	if len(lines) != len(want) {
		t.Fatalf("lines = %+v", lines)
	}
	for i, line := range lines {
		if line.Message != want[i] || line.Level != "info" {
			t.Fatalf("line %d = %+v", i, line)
		}
	}
	// Seq is assigned in append order, starting at 1.
	for i, line := range lines {
		if line.Seq != uint64(i+1) {
			t.Fatalf("line %d seq = %d", i, line.Seq)
		}
	}
}

func TestLogBufWriterConcurrent(t *testing.T) {
	buf := NewLogBuf(1000)
	w := buf.Writer("info")
	var wg sync.WaitGroup
	for g := 0; g < 8; g++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for i := 0; i < 50; i++ {
				fmt.Fprintf(w, "g%d-line%d\n", id, i)
			}
		}(g)
	}
	wg.Wait()
	if got := len(buf.Tail(0)); got != 400 {
		t.Fatalf("expected 400 lines, got %d", got)
	}
}

func TestProxyLogWriterStripsFormattingAndMapsLevel(t *testing.T) {
	buf := NewLogBuf(10)
	w := buf.ProxyWriter()
	w.WriteMessage(4, "\x1b[36mINFO\x1b[0m[0012] [\x1b[38;5;45m3921874\x1b[0m 1.2s] inbound/vless[vr]: inbound connection from 1.2.3.4:5555\n")
	w.WriteMessage(2, "ERROR[0013] inbound/vless[vr]: process connection from 5.6.7.8:1: REALITY: processed invalid connection")
	w.WriteMessage(3, "WARN[0014] dns: exchange failed")
	w.WriteMessage(5, "DEBUG[0015] router: match rule")
	w.WriteMessage(4, "\x1b[36mINFO\x1b[0m[0016] \n")
	got := buf.Tail(0)
	if len(got) != 4 {
		t.Fatalf("lines = %+v", got)
	}
	want := []struct{ level, msg string }{
		{"info", "[3921874 1.2s] inbound/vless[vr]: inbound connection from 1.2.3.4:5555"},
		{"error", "inbound/vless[vr]: process connection from 5.6.7.8:1: REALITY: processed invalid connection"},
		{"warn", "dns: exchange failed"},
		{"debug", "router: match rule"},
	}
	for i, line := range got {
		if line.Source != LogSourceProxy || line.Level != want[i].level || line.Message != want[i].msg {
			t.Fatalf("line %d = %+v, want %+v", i, line, want[i])
		}
	}
}

func TestAgentWriterRaisesFailuresToWarn(t *testing.T) {
	buf := NewLogBuf(10)
	w := buf.Writer("info")
	_, _ = w.Write([]byte("2027/01/01 启动下发：完成\n2027/01/01 下发配置失败：连接超时\nuplink: dial tcp: connection refused\n"))
	got := buf.Tail(0)
	levels := []string{got[0].Level, got[1].Level, got[2].Level}
	if levels[0] != "info" || levels[1] != "warn" || levels[2] != "warn" {
		t.Fatalf("levels = %v", levels)
	}
	for _, line := range got {
		if line.Source != LogSourceAgent {
			t.Fatalf("source = %q", line.Source)
		}
	}
}
