package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/httpapi"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

const (
	mediaCount   = 100_000
	accountCount = 10
	baseTime     = 1_750_000_000_000
)

type perfDatabase struct {
	dir      string
	db       *store.Store
	accounts []accounts.Account
}

func seedPerformance(t testing.TB) perfDatabase {
	t.Helper()
	dir := t.TempDir()
	ctx := context.Background()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(dir, "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	var accounts []accounts.Account
	for i := 1; i <= accountCount; i++ {
		a, err := db.Accounts.SignIn(ctx, fmt.Sprintf("studio-fixture-%d", i), "Fixture", i == 1)
		if err != nil {
			t.Fatal(err)
		}
		if a.ID != int64(i) {
			t.Fatalf("unexpected fixture account ID %d", a.ID)
		}
		accounts = append(accounts, a)
	}
	err = db.Write(ctx, func(tx *sql.Tx) error {
		// Blocks of 40 items share a set in each account.
		if _, err := tx.ExecContext(ctx, `WITH RECURSIVE samples(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM samples WHERE i+1<?)
			INSERT INTO sets(id,account_id,origin,created_at) SELECT i+1, i % 10 + 1, 'composer', 0 FROM samples`, (mediaCount/40+1)*10); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `WITH RECURSIVE samples(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM samples WHERE i+1<?)
			INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,settings,set_id,created_at,title,notes)
			SELECT i % 10 + 1,
			CASE WHEN (i/10)%7=0 THEN 'video' ELSE 'image' END,
			printf('fixture/%08x',i),1024,1024,0,'image/png',
			CASE WHEN (i/10)%2=0 THEN 'coastal landscape ' ELSE 'city architecture ' END ||
			'with warm afternoon light and natural colours, framed from a distance with texture, fine detail and defined silhouettes',
			CASE WHEN (i/10)%3=0 THEN 'fixture-a' ELSE 'fixture-b' END,
			json_object('seed',i,'size','1024x1024','steps',28),
			(i/40)*10 + i % 10 + 1,?+i,
			CASE WHEN (i/10)%53=0 THEN 'paper lantern' ELSE 'Study' END,
			CASE WHEN (i/10)%2=0 THEN 'The wind softened the surface of the water.' ELSE '' END
			FROM samples`, mediaCount, baseTime)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return perfDatabase{dir, db, accounts}
}

type perfAPI struct {
	server  *httptest.Server
	client  *http.Client
	hub     *events.Hub
	cookies []*http.Cookie
}

func performanceAPI(t testing.TB, data perfDatabase) perfAPI {
	t.Helper()
	ctx := context.Background()
	var identity *httptest.Server
	identity = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/.well-known/openid-configuration" {
			http.NotFound(w, r)
			return
		}
		json.NewEncoder(w).Encode(map[string]any{"issuer": identity.URL, "authorization_endpoint": identity.URL + "/auth",
			"token_endpoint": identity.URL + "/token", "jwks_uri": identity.URL + "/keys", "id_token_signing_alg_values_supported": []string{"RS256"}})
	}))
	defer identity.Close()
	a, err := auth.New(ctx, data.db, config.Auth{Mode: "oidc", Issuer: identity.URL, ClientID: "fixture"}, "http://localhost")
	if err != nil {
		t.Fatal(err)
	}
	f := perfAPI{hub: events.New()}
	f.server = httptest.NewServer(httpapi.API{Auth: a, DB: data.db, Events: f.hub}.Handler())
	t.Cleanup(f.server.Close)
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.MaxIdleConnsPerHost = 64
	f.client = &http.Client{Transport: transport, Timeout: 15 * time.Second}
	t.Cleanup(transport.CloseIdleConnections)
	for _, account := range data.accounts {
		token := rand.Text()
		hash := fmt.Sprintf("%x", sha256.Sum256([]byte(token)))
		if err := data.db.Accounts.SaveSession(ctx, account.ID, hash, ""); err != nil {
			t.Fatal(err)
		}
		f.cookies = append(f.cookies, &http.Cookie{Name: "studio_session", Value: token})
	}
	return f
}

func (f perfAPI) get(path string, account int) (*http.Response, error) {
	req, err := http.NewRequest("GET", f.server.URL+path, nil)
	if err != nil {
		return nil, err
	}
	req.AddCookie(f.cookies[account])
	return f.client.Do(req)
}

var performanceCases = []struct{ name, path, term string }{
	{"list", "/api/media?limit=50", ""},
	{"common search", "/api/media?limit=50&q=landscape", "landscape"},
	{"selective search", "/api/media?limit=50&q=lantern", "lantern"},
}

func (f perfAPI) media(index, mode int) (time.Duration, error) {
	c := performanceCases[mode]
	account := index % accountCount
	path := c.path
	if (index/accountCount)%2 != 0 {
		path += fmt.Sprintf("&cursor=%d.%d", int64(baseTime)+mediaCount/2, mediaCount/2+1)
	}
	start := time.Now()
	res, err := f.get(path, account)
	if err != nil {
		return 0, err
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(res.Body)
	elapsed := time.Since(start)
	if err != nil {
		return 0, err
	}
	if res.StatusCode != 200 {
		return 0, fmt.Errorf("media returned HTTP %d: %s", res.StatusCode, raw)
	}
	var page struct {
		Items []struct {
			Prompt, Title string
			// The fixture seeds item i with seed i for account i%10+1.
			Settings struct{ Seed int }
		}
	}
	if err = json.Unmarshal(raw, &page); err != nil {
		return 0, err
	}
	if len(page.Items) == 0 || len(page.Items) > 50 {
		return 0, fmt.Errorf("unexpected page length %d", len(page.Items))
	}
	for _, item := range page.Items {
		if item.Settings.Seed%accountCount != account || c.term != "" && !strings.Contains(item.Prompt+" "+item.Title, c.term) {
			return 0, fmt.Errorf("media result did not match the account or search")
		}
	}
	return elapsed, nil
}

func percentile(samples []time.Duration, percent int) time.Duration {
	slices.Sort(samples)
	return samples[(len(samples)*percent+99)/100-1]
}

func localPerformance(t testing.TB) {
	t.Helper()
	if os.Getenv("STUDIO_PERF") != "1" {
		t.Skip("set STUDIO_PERF=1 to run local performance measurements")
	}
}

func TestStudioPerformanceBudgets(t *testing.T) {
	t.Parallel()
	localPerformance(t)
	data := seedPerformance(t)
	t.Run("media", func(t *testing.T) {
		f := performanceAPI(t, data)
		const workers = 8
		const requests = 800
		for mode, c := range performanceCases {
			samples := make([]time.Duration, requests)
			errors := make(chan error, workers)
			for i := range 20 {
				if _, err := f.media(i, mode); err != nil {
					t.Fatal(err)
				}
			}
			var wg sync.WaitGroup
			for worker := range workers {
				wg.Go(func() {
					for i := worker; i < requests; i += workers {
						var err error
						samples[i], err = f.media(i, mode)
						if err != nil {
							errors <- err
							return
						}
					}
				})
			}
			wg.Wait()
			close(errors)
			for err := range errors {
				t.Fatal(err)
			}
			p99 := percentile(samples, 99)
			t.Logf("%s: n=%d, concurrency=%d, p50=%s p99=%s max=%s", c.name, len(samples), workers,
				percentile(samples, 50), p99, samples[len(samples)-1])
			if p99 >= 100*time.Millisecond {
				t.Errorf("%s p99 missed the 100 ms budget", c.name)
			}
		}
	})
	t.Run("sse", func(t *testing.T) {
		f := performanceAPI(t, data)
		const bursts = 8
		var samples []time.Duration
		for i := range bursts {
			samples = append(samples, sseBurst(t, f, i)...)
		}
		p99 := percentile(samples, 99)
		maximum := samples[len(samples)-1]
		t.Logf("SSE: n=%d, 50 clients × 100 events × %d bursts, p50=%s p99=%s max=%s, dropped=%d",
			len(samples), bursts, percentile(samples, 50), p99, maximum, 50*100*bursts-len(samples))
		if maximum >= 50*time.Millisecond || len(samples) != 50*100*bursts {
			t.Error("SSE missed the 50 ms maximum or delivery budget")
		}
	})
	t.Run("cold_start", func(t *testing.T) { coldStarts(t, data) })
	t.Run("idle", func(t *testing.T) { idlePerformance(t, data) })
}

func BenchmarkStudioMedia(b *testing.B) {
	localPerformance(b)
	f := performanceAPI(b, seedPerformance(b))
	for mode, c := range performanceCases {
		b.Run(c.name, func(b *testing.B) {
			i := 0
			b.ReportAllocs()
			for b.Loop() {
				if _, err := f.media(i, mode); err != nil {
					b.Fatal(err)
				}
				i++
			}
		})
	}
}

func BenchmarkStudioSSE(b *testing.B) {
	localPerformance(b)
	f := performanceAPI(b, seedPerformance(b))
	i := 0
	b.ReportAllocs()
	for b.Loop() {
		sseBurst(b, f, i)
		i++
	}
}
