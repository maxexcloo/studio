package media

import (
	"encoding/base64"
	"testing"
)

// The expected hashes come from the reference JavaScript encoder.
func TestEncodeThumbHash(t *testing.T) {
	t.Parallel()
	for alpha, want := range map[bool]string{false: "mSgKPIxEVqgQlovAWojPC6igKA==", true: "WiiKK4wtZldCqMCuDregJxBTeHeHiHc="} {
		const w, h = 5, 3
		var pixels []byte
		for y := 0; y < h; y++ {
			for x := 0; x < w; x++ {
				a := byte(255)
				if alpha && x == 0 {
					a = 100
				}
				pixels = append(pixels, byte((x*x*37+y*91+11)%256), byte((y*y*53+x*29+5)%256), byte((x*y*71+x*13+y*3)%256), a)
			}
		}
		if got := base64.StdEncoding.EncodeToString(encodeThumbHash(w, h, pixels)); got != want {
			t.Errorf("alpha %v: got %s, want %s", alpha, got, want)
		}
	}
}
