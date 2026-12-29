package core

import (
	"testing"

	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
)

func TestUnseenVideosLendTheirLimitToImages(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		image, video  wire.Quota
		waiting, want int
	}{
		"few waiting":           {wire.Quota{Limit: 200}, wire.Quota{Limit: 100}, 40, 0},
		"half way":              {wire.Quota{Limit: 200}, wire.Quota{Limit: 100}, 70, 37},
		"many waiting":          {wire.Quota{Limit: 200}, wire.Quota{Limit: 100}, 500, 75},
		"only what is left":     {wire.Quota{Limit: 200}, wire.Quota{Limit: 100, Used: 90}, 500, 10},
		"keeps what images had": {wire.Quota{Limit: 200, Used: 230}, wire.Quota{Limit: 100}, 0, 30},
	} {
		if got := lent(c.image, c.video, c.waiting); got != c.want {
			t.Errorf("%s: lent %d, want %d", name, got, c.want)
		}
	}
}
