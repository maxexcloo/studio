package media

import (
	"bytes"
	"context"
	"encoding/base64"
	"image"
	"image/color"
	_ "image/png"
	"io"
	"math"
	"os"
	"os/exec"
	"time"

	"github.com/maxexcloo/studio/internal/store/items"
)

// hashScale has ffmpeg shrink a picture to what a ThumbHash is worked out from.
const hashScale = "scale=w='min(32,iw)':h='min(32,ih)':force_original_aspect_ratio=decrease,format=rgba"

// thumbHash is the base64 ThumbHash of a thumbnail, which ffmpeg shrinks to fit 32 pixels first.
func thumbHash(ctx context.Context, thumb string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	var out bytes.Buffer
	cmd := exec.CommandContext(ctx, "ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "file", "-threads", "1",
		"-i", thumb, "-frames:v", "1", "-filter_threads", "1", "-vf",
		hashScale,
		"-f", "image2pipe", "-c:v", "png", "-")
	cmd.Stdout = &out
	if err := cmd.Run(); err != nil {
		return "", err
	}
	return hashOf(&out)
}

// readThumbHash is the ThumbHash of a picture thumbnail already shrank.
func readThumbHash(path string) (string, error) {
	file, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer file.Close()
	return hashOf(file)
}

// hashOf is the ThumbHash of a picture that fits 32 pixels.
func hashOf(picture io.Reader) (string, error) {
	img, _, err := image.Decode(picture)
	if err != nil {
		return "", err
	}
	bounds := img.Bounds()
	rgba := make([]byte, 0, bounds.Dx()*bounds.Dy()*4)
	for y := bounds.Min.Y; y < bounds.Max.Y; y++ {
		for x := bounds.Min.X; x < bounds.Max.X; x++ {
			c := color.NRGBAModel.Convert(img.At(x, y)).(color.NRGBA)
			rgba = append(rgba, c.R, c.G, c.B, c.A)
		}
	}
	return base64.StdEncoding.EncodeToString(encodeThumbHash(bounds.Dx(), bounds.Dy(), rgba)), nil
}

// EnsureThumbhash makes, in the background, the ThumbHash of an item stored before Studio kept
// them, once the first thumbnail request asks, so the request never waits for it. It skips the
// work while two others are already making one.
func (f *Files) EnsureThumbhash(ctx context.Context, item items.Media) {
	if item.Thumbhash != "" {
		return
	}
	select {
	case f.hashing <- struct{}{}:
	default:
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), time.Minute)
	go func() {
		defer func() { <-f.hashing }()
		defer cancel()
		if hash, err := thumbHash(ctx, f.thumbPath(item.Path)); err == nil {
			_ = f.db.Items.SetThumbhash(ctx, item.Path, hash)
		}
	}()
}

// encodeThumbHash is Evan Wallace's ThumbHash (https://evanw.github.io/thumbhash/) of an image no
// larger than 100 by 100 pixels, given as non-premultiplied RGBA.
func encodeThumbHash(w, h int, rgba []byte) []byte {
	round := func(x float64) int { return int(math.Floor(x + 0.5)) }
	var avgR, avgG, avgB, avgA float64
	for i := 0; i < w*h; i++ {
		alpha := float64(rgba[i*4+3]) / 255
		avgR += alpha / 255 * float64(rgba[i*4])
		avgG += alpha / 255 * float64(rgba[i*4+1])
		avgB += alpha / 255 * float64(rgba[i*4+2])
		avgA += alpha
	}
	if avgA > 0 {
		avgR, avgG, avgB = avgR/avgA, avgG/avgA, avgB/avgA
	}
	hasAlpha := avgA < float64(w*h)
	limit := 7.0
	if hasAlpha {
		limit = 5
	}
	longest := float64(max(w, h))
	lx := max(1, round(limit*float64(w)/longest))
	ly := max(1, round(limit*float64(h)/longest))
	l, p, q, a := make([]float64, w*h), make([]float64, w*h), make([]float64, w*h), make([]float64, w*h)
	for i := range l {
		alpha := float64(rgba[i*4+3]) / 255
		r := avgR*(1-alpha) + alpha/255*float64(rgba[i*4])
		g := avgG*(1-alpha) + alpha/255*float64(rgba[i*4+1])
		b := avgB*(1-alpha) + alpha/255*float64(rgba[i*4+2])
		l[i], p[i], q[i], a[i] = (r+g+b)/3, (r+g)/2-b, r-g, alpha
	}
	// encode returns a channel's DC term, its AC terms scaled to 0..1 and their largest magnitude.
	encode := func(channel []float64, nx, ny int) (dc float64, ac []float64, scale float64) {
		fx := make([]float64, w)
		for cy := 0; cy < ny; cy++ {
			for cx := 0; cx*ny < nx*(ny-cy); cx++ {
				f := 0.0
				for x := range fx {
					fx[x] = math.Cos(math.Pi / float64(w) * float64(cx) * (float64(x) + 0.5))
				}
				for y := 0; y < h; y++ {
					fy := math.Cos(math.Pi / float64(h) * float64(cy) * (float64(y) + 0.5))
					for x := 0; x < w; x++ {
						// Converting the product stops arm64 fusing it into the sum, which rounds differently.
						f += float64(channel[x+y*w] * fx[x] * fy)
					}
				}
				f /= float64(w * h)
				if cx > 0 || cy > 0 {
					ac = append(ac, f)
					scale = math.Max(scale, math.Abs(f))
				} else {
					dc = f
				}
			}
		}
		if scale > 0 {
			for i := range ac {
				ac[i] = 0.5 + 0.5/scale*ac[i]
			}
		}
		return dc, ac, scale
	}
	lDC, lAC, lScale := encode(l, max(3, lx), max(3, ly))
	pDC, pAC, pScale := encode(p, 3, 3)
	qDC, qAC, qScale := encode(q, 3, 3)
	var aDC, aScale float64
	var aAC []float64
	if hasAlpha {
		aDC, aAC, aScale = encode(a, 5, 5)
	}
	landscape := w > h
	header24 := round(63*lDC) | round(31.5+31.5*pDC)<<6 | round(31.5+31.5*qDC)<<12 | round(31*lScale)<<18
	if hasAlpha {
		header24 |= 1 << 23
	}
	header16 := lx | round(63*pScale)<<3 | round(63*qScale)<<9
	if landscape {
		header16 = ly | round(63*pScale)<<3 | round(63*qScale)<<9 | 1<<15
	}
	hash := []byte{byte(header24), byte(header24 >> 8), byte(header24 >> 16), byte(header16), byte(header16 >> 8)}
	channels := [][]float64{lAC, pAC, qAC}
	if hasAlpha {
		hash = append(hash, byte(round(15*aDC)|round(15*aScale)<<4))
		channels = append(channels, aAC)
	}
	start, index := len(hash), 0
	for _, channel := range channels {
		for _, f := range channel {
			if start+index>>1 >= len(hash) {
				hash = append(hash, 0)
			}
			hash[start+index>>1] |= byte(round(15*f) << ((index & 1) << 2))
			index++
		}
	}
	return hash
}
