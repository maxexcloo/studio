package updater

import (
	"errors"
	"net/http"
	"path/filepath"
	"testing"
	"testing/synctest"
	"time"
)

type answer func(*http.Request) (*http.Response, error)

func (a answer) RoundTrip(r *http.Request) (*http.Response, error) { return a(r) }

// A check that fails is made again in a quarter of an hour, and one that doesn't at the usual interval.
func TestAFailedCheckIsMadeAgainSoon(t *testing.T) {
	t.Parallel()
	exe := filepath.Join(t.TempDir(), "studio")
	synctest.Test(t, func(t *testing.T) {
		start, asked := time.Now(), []time.Duration{}
		u := New(Options{ExecutablePath: exe, Version: "2026.12.26.7564 (abc1234)", Mode: ModeCheck, GOOS: "linux", GOARCH: "amd64",
			ReleaseURL: "http://releases.example/latest", StartupDelay: time.Second, Interval: DefaultInterval,
			HTTPClient: &http.Client{Transport: answer(func(r *http.Request) (*http.Response, error) {
				asked = append(asked, time.Since(start))
				if len(asked) <= 2 {
					return nil, errors.New("no route to host")
				}
				return &http.Response{StatusCode: http.StatusNotModified, Body: http.NoBody, Request: r}, nil
			})}})
		go u.Run(t.Context())
		time.Sleep(7 * time.Hour)
		synctest.Wait()
		want := []time.Duration{time.Second, time.Second + retryAfter, time.Second + 2*retryAfter, time.Second + 2*retryAfter + DefaultInterval}
		if len(asked) != len(want) {
			t.Fatalf("asked at %v, want %v", asked, want)
		}
		for i := range want {
			if asked[i] != want[i] {
				t.Errorf("check %d at %v, want %v", i, asked[i], want[i])
			}
		}
	})
}
