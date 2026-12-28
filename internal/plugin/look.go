package plugin

import (
	"context"
	"errors"
	"io"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/media"
)

// MaxLook is the most pictures a tool looks at in one call.
const MaxLook = 6

const (
	maxLookBytes  = 2 << 20
	maxLookSource = 32 << 20
	lookTimeout   = 20 * time.Second
)

// Each runs do for 0 to n-1, three at a time, and waits for them all.
func Each(n int, do func(i int)) {
	var wg sync.WaitGroup
	places := make(chan struct{}, 3)
	for i := range n {
		wg.Go(func() {
			places <- struct{}{}
			defer func() { <-places }()
			do(i)
		})
	}
	wg.Wait()
}

// Picture is an outside picture, or a video for its first frame, that a tool looks at. Without a
// Fetch there is nothing to show.
type Picture struct {
	// Key names its thumbnail among those Studio keeps.
	Key   string
	Fetch func(context.Context) (io.ReadCloser, error)
}

// Look makes the previews a tool answers with, in order, and says of each picture why it has none,
// or "" when it does.
func Look(ctx context.Context, files *media.Files, pictures []Picture) ([]Image, []string) {
	previews, missing := make([][]byte, len(pictures)), make([]string, len(pictures))
	Each(len(pictures), func(i int) {
		data, err := preview(ctx, files, pictures[i])
		switch {
		case errors.Is(err, media.ErrLargeThumbnail):
			missing[i] = "too large to show"
		case err != nil || len(data) == 0:
			missing[i] = "unavailable"
		default:
			previews[i] = data
		}
	})
	images := make([]Image, 0, len(pictures))
	for _, data := range previews {
		if data != nil {
			images = append(images, Image{MIME: "image/webp", Data: data})
		}
	}
	return images, missing
}

func preview(ctx context.Context, files *media.Files, p Picture) ([]byte, error) {
	if p.Fetch == nil {
		return nil, errors.New("no picture to fetch")
	}
	ctx, cancel := context.WithTimeout(ctx, lookTimeout)
	defer cancel()
	return files.RemoteThumbData(ctx, p.Key, func(ctx context.Context) (io.ReadCloser, error) {
		body, err := p.Fetch(ctx)
		if err != nil {
			return nil, err
		}
		return struct {
			io.Reader
			io.Closer
		}{io.LimitReader(body, maxLookSource), body}, nil
	}, maxLookBytes)
}
