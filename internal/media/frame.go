package media

import (
	"bytes"
	"context"
	"os/exec"
	"strconv"

	"github.com/maxexcloo/studio/internal/store"
)

func (f *Files) Frame(ctx context.Context, item store.Media, seconds float64) ([]byte, error) {
	source, err := f.original(item)
	if err != nil {
		return nil, err
	}
	var data bytes.Buffer
	cmd := exec.CommandContext(ctx, "ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "file",
		"-ss", strconv.FormatFloat(seconds, 'f', 3, 64), "-threads", "1", "-i", source,
		"-map", "0:v:0", "-frames:v", "1", "-an", "-vf", "scale=w='min(2048,iw)':h=-2", "-filter_threads", "1",
		"-threads", "1", "-c:v", "libwebp", "-f", "webp", "pipe:1")
	cmd.Stdout = &data
	err = cmd.Run()
	return data.Bytes(), err
}
