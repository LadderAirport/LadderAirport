package control

import (
	"bytes"
	"io"
	"regexp"
	"strings"
	"sync"
	"time"
)

// defaultLogBufSize holds a few minutes of proxy connection logs on a busy
// node while keeping memory bounded (a line is typically under 200 bytes).
const defaultLogBufSize = 5000

// Log sources. The panel shows and filters them separately.
const (
	LogSourceAgent = "agent"
	LogSourceProxy = "proxy" // sing-box
)

// LogLine is a ring-buffer log entry (maps cleanly to agentv1.LogLine).
// Seq is a per-buffer monotonically increasing sequence number, starting at 1.
type LogLine struct {
	Seq      uint64
	TsUnixMs int64
	Source   string // LogSourceAgent | LogSourceProxy
	Level    string // debug | info | warn | error
	Message  string
}

// LogBuf is a fixed-size ring buffer of log lines with live subscribers.
type LogBuf struct {
	mu      sync.Mutex
	buf     []LogLine
	size    int
	next    int
	count   int
	seq     uint64
	subs    map[int]chan LogLine
	subNext int
}

func NewLogBuf(size int) *LogBuf {
	if size <= 0 {
		size = defaultLogBufSize
	}
	return &LogBuf{
		buf:  make([]LogLine, size),
		size: size,
		subs: make(map[int]chan LogLine),
	}
}

// Append records an agent log line.
func (b *LogBuf) Append(level, message string) {
	b.AppendFrom(LogSourceAgent, level, message)
}

// AppendFrom records a line from the given source.
func (b *LogBuf) AppendFrom(source, level, message string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.seq++
	line := LogLine{
		Seq:      b.seq,
		TsUnixMs: time.Now().UnixMilli(),
		Source:   source,
		Level:    level,
		Message:  message,
	}
	b.buf[b.next] = line
	b.next = (b.next + 1) % b.size
	if b.count < b.size {
		b.count++
	}
	for _, ch := range b.subs {
		select {
		case ch <- line:
		default:
			// Slow subscriber: drop this line for them to avoid blocking Append.
		}
	}
}

// Tail returns up to n most recent lines (oldest first). n <= 0 returns all stored lines.
func (b *LogBuf) Tail(n int) []LogLine {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.count == 0 {
		return nil
	}
	if n <= 0 || n > b.count {
		n = b.count
	}
	out := make([]LogLine, n)
	start := (b.next - n + b.size) % b.size
	for i := 0; i < n; i++ {
		out[i] = b.buf[(start+i)%b.size]
	}
	return out
}

// Subscribe returns a channel of live lines and a cancel function.
// The channel is closed when cancel is called.
func (b *LogBuf) Subscribe() (<-chan LogLine, func()) {
	ch := make(chan LogLine, 64)
	b.mu.Lock()
	id := b.subNext
	b.subNext++
	b.subs[id] = ch
	b.mu.Unlock()

	var once sync.Once
	cancel := func() {
		once.Do(func() {
			b.mu.Lock()
			delete(b.subs, id)
			b.mu.Unlock()
			close(ch)
		})
	}
	return ch, cancel
}

// Writer returns an io.Writer that appends each newline-terminated line to the
// buffer as an agent log. Partial lines are held until their newline arrives.
// It is safe for concurrent use and is meant to be combined with the standard
// logger via io.MultiWriter, e.g. log.SetOutput(io.MultiWriter(os.Stderr,
// logs.Writer("info"))), so StreamLogs can serve process logs.
//
// The standard logger has no levels, so lines reporting a failure are raised
// to warn (see agentLogLevel); level is used for everything else.
func (b *LogBuf) Writer(level string) io.Writer {
	return &lineWriter{buf: b, level: level}
}

// agentFailureRE matches agent log lines that report a failure. Agent logs
// are Chinese (失败/错误/无法/拒绝) with wrapped Go errors in English.
var agentFailureRE = regexp.MustCompile(`失败|错误|无法|拒绝|超时|(?i)\b(error|failed|failure|panic|refused|timeout)\b`)

func agentLogLevel(fallback, message string) string {
	if agentFailureRE.MatchString(message) {
		return "warn"
	}
	return fallback
}

// ansiRE matches terminal color escapes emitted by sing-box's formatter.
var ansiRE = regexp.MustCompile("\x1b\\[[0-9;]*m")

// singboxPrefixRE matches the level/elapsed prefix sing-box puts before every
// message ("INFO[0012] "); the panel shows its own timestamp and level.
var singboxPrefixRE = regexp.MustCompile(`^[A-Z]+\[\d+\] `)

// ProxyLogWriter adapts the ring buffer to sing-box's platform log writer
// (log.PlatformWriter) so proxy logs reach StreamLogs with their real level.
type ProxyLogWriter struct{ buf *LogBuf }

func (b *LogBuf) ProxyWriter() *ProxyLogWriter { return &ProxyLogWriter{buf: b} }

// WriteMessage implements sing-box log.PlatformWriter. level follows sing-box
// (0 panic … 6 trace).
func (w *ProxyLogWriter) WriteMessage(level uint8, message string) {
	message = singboxPrefixRE.ReplaceAllString(ansiRE.ReplaceAllString(message, ""), "")
	message = strings.TrimRight(message, "\r\n")
	if message == "" {
		return
	}
	w.buf.AppendFrom(LogSourceProxy, singboxLevel(level), message)
}

func singboxLevel(level uint8) string {
	switch {
	case level <= 2: // panic, fatal, error
		return "error"
	case level == 3:
		return "warn"
	case level == 4:
		return "info"
	default: // debug, trace
		return "debug"
	}
}

type lineWriter struct {
	buf   *LogBuf
	level string
	mu    sync.Mutex
	pend  []byte
}

func (w *lineWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.pend = append(w.pend, p...)
	for {
		i := bytes.IndexByte(w.pend, '\n')
		if i < 0 {
			return len(p), nil
		}
		line := w.pend[:i]
		if n := len(line); n > 0 && line[n-1] == '\r' {
			line = line[:n-1]
		}
		if len(line) > 0 {
			text := string(line)
			w.buf.AppendFrom(LogSourceAgent, agentLogLevel(w.level, text), text)
		}
		w.pend = w.pend[i+1:]
	}
}
