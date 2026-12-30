package media

import (
	"bufio"
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/store/items"
)

// Waveform is a clip's loudness across its length, for the viewer to draw and seek on.
type Waveform struct {
	// Peaks holds the loudest point of each of 400 equal slices, 0 to 100 of the loudest overall.
	Peaks []int `json:"peaks"`
	// Cover is set when the file carries its own picture, which its thumbnail then shows.
	Cover bool `json:"cover"`
}

const (
	peaksSuffix = ".peaks.json"
	peakSlices  = 400
)

// Waveform reads a clip's waveform, made once and kept beside its original.
func (f *Files) Waveform(ctx context.Context, record items.Media) (Waveform, error) {
	path := f.derivedPath(record.Path, peaksSuffix)
	var w Waveform
	if data, err := os.ReadFile(path); err == nil && json.Unmarshal(data, &w) == nil {
		return w, nil
	}
	f.displayMu.Lock()
	if done, ok := f.making[path]; ok {
		f.displayMu.Unlock()
		select {
		case <-done:
			return f.Waveform(ctx, record)
		case <-ctx.Done():
			return Waveform{}, ctx.Err()
		}
	}
	done := make(chan struct{})
	f.making[path] = done
	f.displayMu.Unlock()
	defer func() {
		f.displayMu.Lock()
		delete(f.making, path)
		f.displayMu.Unlock()
		close(done)
	}()
	if data, err := os.ReadFile(path); err == nil && json.Unmarshal(data, &w) == nil {
		return w, nil
	}
	w, err := peaks(ctx, f.original(record))
	if err != nil {
		return Waveform{}, err
	}
	// Losing the copy only means making it again.
	if data, err := json.Marshal(w); err == nil {
		if dir, err := os.MkdirTemp(f.root, ".staging-"); err == nil {
			defer os.RemoveAll(dir)
			staged := filepath.Join(dir, "peaks.json")
			if os.WriteFile(staged, data, 0o600) == nil {
				_ = f.keepDisplay(ctx, record.Path, staged, path)
			}
		}
	}
	return w, nil
}

// peaks decodes input to 8 kHz mono, keeping only the loudest sample of every 10 ms, then the
// loudest of those in each slice.
func peaks(ctx context.Context, input string) (Waveform, error) {
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	probed, err := probeMedia(ctx, input)
	if err != nil {
		return Waveform{}, err
	}
	var stderr bytes.Buffer
	cmd := exec.CommandContext(ctx, "ffmpeg", "-nostdin", "-v", "error",
		"-protocol_whitelist", "file", "-threads", "1", "-i", input,
		"-map", "0:a:0", "-ac", "1", "-ar", "8000", "-f", "s16le", "-")
	cmd.Stderr = &stderr
	out, err := cmd.StdoutPipe()
	if err != nil {
		return Waveform{}, err
	}
	if err := cmd.Start(); err != nil {
		return Waveform{}, err
	}
	var chunks []int
	r := bufio.NewReader(out)
	chunk := make([]byte, 160)
	var read error
	for read == nil {
		var n int
		n, read = io.ReadFull(r, chunk)
		loudest := 0
		for i := 0; i+1 < n; i += 2 {
			loudest = max(loudest, abs(int(int16(binary.LittleEndian.Uint16(chunk[i:])))))
		}
		if n >= 2 {
			chunks = append(chunks, loudest)
		}
	}
	if err := cmd.Wait(); err != nil {
		return Waveform{}, fmt.Errorf("%w: %s", err, strings.TrimSpace(stderr.String()))
	}
	if !errors.Is(read, io.EOF) && !errors.Is(read, io.ErrUnexpectedEOF) {
		return Waveform{}, read
	}
	w := Waveform{Peaks: make([]int, peakSlices), Cover: probed.width > 0}
	if len(chunks) == 0 {
		return w, nil
	}
	top := 0
	for i := range w.Peaks {
		from := i * len(chunks) / peakSlices
		to := max((i+1)*len(chunks)/peakSlices, from+1)
		for _, c := range chunks[from:to] {
			w.Peaks[i] = max(w.Peaks[i], c)
		}
		top = max(top, w.Peaks[i])
	}
	if top > 0 {
		for i, p := range w.Peaks {
			w.Peaks[i] = (p*100 + top/2) / top
		}
	}
	return w, nil
}

func abs(n int) int {
	if n < 0 {
		return -n
	}
	return n
}
