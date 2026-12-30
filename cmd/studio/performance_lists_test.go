package main

import (
	"bufio"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

const listMedia = 40_000

// seedLists writes a gallery shaped like a long-used one: three accounts, sets with versions,
// captions, tags, LoRAs, verdicts, shares, legacy imports and the jobs that made them.
func seedLists(t *testing.T, path string) {
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for i, subject := range []string{"local", "studio-fixture-2", "studio-fixture-3"} {
		if a, err := db.Accounts.SignIn(ctx, subject, "Studio", i == 0); err != nil || a.ID != int64(i+1) {
			t.Fatalf("fixture account %d: %v", a.ID, err)
		}
	}
	now := time.Now().UnixMilli()
	err = db.Write(ctx, func(tx *sql.Tx) error {
		for _, statement := range []string{
			// Blocks of 40 items share an account (80% local) and sets of four share a prompt.
			`WITH RECURSIVE n(g) AS (VALUES(0) UNION ALL SELECT g+1 FROM n WHERE g+1<?1/4)
			INSERT INTO sets(id,account_id,origin,title,created_at)
			SELECT g+1, CASE WHEN (g/10)%10<8 THEN 1 WHEN (g/10)%10=8 THEN 2 ELSE 3 END, 'composer',
				CASE WHEN g%25=0 THEN 'Series ' || g ELSE '' END, 0 FROM n WHERE g%9<>0`,
			`WITH RECURSIVE n(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM n WHERE i+1<?1),
			s AS (SELECT i, i/4 AS g, CASE WHEN (i/40)%10<8 THEN 1 WHEN (i/40)%10=8 THEN 2 ELSE 3 END AS a,
				json_extract('["coastal landscape at dusk","city architecture in rain","portrait of a woman in a linen dress","forest path in autumn","still life with fruit and glass","mountain lake under clouds","street market at night","desert dunes with long shadows"]', '$['||((i/4)%8)||']') AS subject,
				json_extract('["oil painting","35mm film photograph","watercolour","studio photograph","digital illustration","charcoal sketch"]', '$['||((i/4)%6)||']') AS style,
				json_extract('[[1024,1024],[832,1216],[1216,832],[2048,2048],[1536,1024]]', '$['||((i/4)%5)||']') AS size,
				?2 - (?1 - i) * 790000 + (i%4) * 1000 AS created FROM n)
			INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,settings,parent_id,set_id,created_at,
				title,title_auto,notes,verdict,hidden,viewed_at,review,bytes,origin,caption,tags,described)
			SELECT a, CASE WHEN g%15=0 THEN 'video' ELSE 'image' END, printf('%d/%08x', a, i), size->>0, size->>1,
				CASE WHEN g%15=0 THEN 5.0 ELSE 0 END, CASE WHEN g%15=0 THEN 'video/mp4' ELSE 'image/png' END,
				subject || ', ' || style || CASE WHEN g%97=0 THEN ', with a paper lantern' ELSE '' END ||
					', soft natural light, shallow depth of field, rich texture and fine detail, balanced composition, muted colours',
				json_extract('["qwen-image","flux-dev","flux-schnell","sdxl-base","hidream","wan-video","chroma","kolors"]', '$['||(g%8)||']'),
				json_object('seed', i, 'steps', 28, 'size', (size->>0) || 'x' || (size->>1), 'guidance', 4.5,
					'loras', CASE WHEN g%4=0 THEN json_array(json_object('name', 'style-' || (g%40), 'strength', 0.8),
						json_object('name', 'detail-' || (g%7), 'strength', 0.5)) ELSE json_array() END),
				CASE WHEN i%4=3 AND g%5=0 THEN i END, CASE WHEN g%9<>0 THEN g+1 END, created,
				CASE WHEN i%3=0 THEN 'Study ' || g ELSE '' END, i%3=0, CASE WHEN i%17=0 THEN 'Keep for the series' ELSE '' END,
				CASE WHEN i%10<2 THEN 'star' WHEN i%10=2 THEN 'hide' ELSE 'neutral' END,
				i%101=0,
				CASE WHEN i%5<3 THEN created + 60000 END, CASE WHEN i%7=0 THEN 'reviewed' ELSE 'pending' END, 1500000,
				CASE WHEN i%20=0 THEN 'upload' WHEN (i/40)%10<3 THEN 'import' WHEN g%20=0 THEN 'chat' WHEN g%10=1 THEN 'dream' ELSE 'composer' END,
				CASE WHEN i%10<9 THEN 'A ' || style || ' of a ' || subject || ', with careful framing and a calm palette.' ELSE '' END,
				json_array(CASE WHEN g%2=0 THEN 'outdoor' ELSE 'indoor' END, 'colour-' || (i%12), 'subject-' || (g%8), 'mood-' || (i%9), 'detail-' || (i%2300)),
				CASE WHEN i%10<9 THEN 'fixture' ELSE '' END
			FROM s`,
			`INSERT INTO media_loras(media_id,account_id,name) SELECT m.id, m.account_id, l.value ->> 'name' FROM media m, json_each(m.settings, '$.loras') l`,
			`INSERT INTO media_verdicts(media_id,previous,created_at) SELECT id,'neutral',created_at+5000 FROM media WHERE verdict<>'neutral'`,
			`INSERT INTO media_shares(id,token_hash,media_id,created_at,salt) SELECT 'share-'||id, hex(randomblob(16)), id, created_at, 'salt'
				FROM media WHERE id%60=0`,
			// One job per set: most done, some failed or cancelled, some failures archived.
			`INSERT INTO jobs(account_id,kind,model,request,status,error,created_at,updated_at,started_at,archived_at,set_id,origin)
				SELECT account_id, min(kind), min(model), json_object('prompt', min(prompt), 'size', '1024x1024', 'n', count(*), 'seed', min(id),
					'num_inference_steps', 28),
				CASE min(id)%40 WHEN 0 THEN 'failed' WHEN 1 THEN 'failed' WHEN 2 THEN 'cancelled' ELSE 'done' END,
				CASE WHEN min(id)%40<2 THEN 'Radiance rejected the request' ELSE '' END,
				min(created_at)-30000, min(created_at), min(created_at)-20000, CASE WHEN min(id)%40=1 THEN min(created_at)+1000 END,
				set_id, min(origin)
				FROM media WHERE set_id IS NOT NULL AND origin NOT IN ('upload','import') GROUP BY set_id ORDER BY min(id)`,
			`UPDATE media SET job_id = j.id FROM jobs j WHERE j.status = 'done' AND j.set_id = media.set_id`,
			`INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at,queue_position)
				SELECT 1, 'image', 'qwen-image', json_object('prompt', 'queued fixture ' || value, 'n', 1), 'queued', ?2, ?2, value
				FROM json_each('[1,2,3,4,5,6,7,8,9,10,11,12]')`,
			`INSERT INTO queue_hold VALUES (1)`,
			`INSERT INTO gallery_views VALUES (1, 'liked-outdoor', 'Liked Outdoor', '{"kind":"image","verdict":"star","tags":["outdoor"]}')`,
			`INSERT INTO gallery_collections VALUES (1, 'picks', 'Picks')`,
			`INSERT INTO gallery_collection_media SELECT 1, 'picks', id FROM media WHERE account_id=1 AND id%150=0`,
		} {
			var args []any
			if strings.Contains(statement, "?") {
				args = []any{listMedia, now}
			}
			if _, err := tx.ExecContext(ctx, statement, args...); err != nil {
				return fmt.Errorf("%w: %.80s", err, strings.TrimSpace(statement))
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

// seedListPlugins adds Library entries and comparisons once their plugins have migrated.
func seedListPlugins(t *testing.T, path string) {
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	err = db.Write(ctx, func(tx *sql.Tx) error {
		for _, statement := range []string{
			`WITH RECURSIVE n(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM n WHERE i+1<210)
			INSERT INTO library_items SELECT 0,
				CASE WHEN i<20 THEN 'models' WHEN i<100 THEN 'loras' WHEN i<160 THEN 'styles' ELSE 'guides' END,
				CASE WHEN i=0 THEN '` + radiancefake.ImageModel + `' ELSE printf('fixture-%03d', i) END,
				'Fixture ' || i, 'A Library entry for measuring lists, with a description of moderate length.',
				CASE WHEN i<20 THEN json_object('kind', 'image', 'defaults', json_object('num_inference_steps', 28))
					WHEN i<100 THEN json_object('family', 'qwen', 'trigger', 'fixture ' || i)
					WHEN i<160 THEN json_object('kind', json_extract('["improve","animate","change"]', '$['||(i%3)||']'),
						'instruction', 'Describe the scene in concrete visual terms and keep the subject.')
					ELSE json_object('instruction', 'Keep the request within its stated subject.') END,
				i%23=0, 1 FROM n WHERE true ON CONFLICT DO NOTHING`,
			`INSERT INTO model_capabilities(model,card)
				SELECT value, json_object('id', value, 'capabilities', json_object('image_generation', 1))
				FROM json_each('["qwen-image","flux-dev","flux-schnell","sdxl-base","hidream","wan-video","chroma","kolors"]') WHERE true
				ON CONFLICT DO NOTHING`,
			`INSERT INTO comparisons(account_id,title,prompt,created_at) SELECT account_id, 'Compare ' || id, request->>'prompt', created_at
				FROM jobs WHERE status='done' AND id%30=0`,
			`INSERT INTO comparison_variants(comparison_id,position,label,kind,model,request,job_id,media_id)
				SELECT c.id, p.value, 'Variant ' || p.value, 'image', 'qwen-image', '{}',
					CASE WHEN p.value<2 THEN (SELECT id FROM jobs WHERE status='done' AND id>c.id*30+p.value*7 ORDER BY id LIMIT 1) END,
					CASE WHEN p.value=2 THEN (SELECT id FROM media WHERE account_id=c.account_id AND id>c.id*90 ORDER BY id LIMIT 1) END
				FROM comparisons c, json_each('[0,1,2]') p`,
		} {
			if _, err := tx.ExecContext(ctx, statement); err != nil {
				return fmt.Errorf("%w: %.80s", err, strings.TrimSpace(statement))
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

type listRoute struct {
	name  string
	paths []string
}

// afterChange rates an item before each request, so nothing computed from media is kept. Its
// recompute counts every item's facets, about 80 ms at this size, so it has a budget of its own.
const afterChange = "facets after a change"

// pageCounts reads seven counts over every item, so it shares that budget.
const pageCounts = "page counts"

// TestStudioListLatency measures Studio's list routes over a 40k-item gallery through the real
// server in single-user mode: STUDIO_PERF=1 go test ./cmd/studio -run TestStudioListLatency -v
func TestStudioListLatency(t *testing.T) {
	t.Parallel()
	localPerformance(t)
	dir := t.TempDir()
	path := filepath.Join(dir, "studio.sqlite")
	seedStart := time.Now()
	seedLists(t, path)
	fake := httptest.NewServer(radiancefake.New())
	defer fake.Close()
	cfg := config.Config{
		DataDir: dir, Auth: config.Auth{Mode: "single-user"},
		Radiance:   config.Radiance{URL: fake.URL, APIKey: "fixture"},
		Background: config.Background{MaxPerMinute: 12},
		Plugins:    map[string]config.Plugin{"compare": {Enabled: true}},
	}
	run := func() func() {
		var listener net.Listener
		cfg.Server, listener = loopbackServer(t)
		ctx, stop := context.WithCancel(t.Context())
		exited := make(chan error, 1)
		go func() { exited <- serve(ctx, cfg, store.Open, nil, listener) }()
		startup, done := context.WithTimeout(ctx, 10*time.Second)
		defer done()
		if err := ready(startup, cfg.Server.Address()); err != nil {
			t.Fatal(err)
		}
		return func() {
			stop()
			if err := <-exited; err != nil {
				t.Error(err)
			}
		}
	}
	// The first start applies the plugins' migrations and seeds the Library.
	run()()
	seedListPlugins(t, path)
	seeded := time.Since(seedStart)
	conditions(t, path, seeded)
	stop := run()
	defer stop()

	jar, _ := cookiejar.New(nil)
	client := &http.Client{Jar: jar, Timeout: 30 * time.Second}
	defer client.CloseIdleConnections()
	origin := "http://" + cfg.Server.Address()
	get := func(path string) (time.Duration, []byte) {
		start := time.Now()
		res, err := client.Get(origin + path)
		if err != nil {
			t.Fatal(err)
		}
		body, err := io.ReadAll(res.Body)
		elapsed := time.Since(start)
		res.Body.Close()
		if err != nil || res.StatusCode != http.StatusOK {
			t.Fatalf("GET %s: HTTP %d %v: %.200s", path, res.StatusCode, err, body)
		}
		return elapsed, body
	}
	get("/api/me")
	verdicts := []string{"star", "neutral"}
	rate := func(i int) {
		req, err := http.NewRequest(http.MethodPut, origin+"/api/media/1/verdict", strings.NewReader(`{"verdict":"`+verdicts[i%2]+`"}`))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Origin", origin)
		res, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		io.Copy(io.Discard, res.Body)
		res.Body.Close()
		if res.StatusCode != http.StatusOK {
			t.Fatalf("rating returned HTTP %d", res.StatusCode)
		}
	}
	model := url.QueryEscape(radiancefake.ImageModel)
	routes := []listRoute{
		{"media newest", []string{"/api/media?limit=60"}},
		{"media pages 1-20", nil},
		{"media kind=video", []string{"/api/media?limit=60&kind=video"}},
		{"media verdict=star", []string{"/api/media?limit=60&verdict=star"}},
		{"media search common", []string{"/api/media?limit=60&q=landscape"}},
		{"media search selective", []string{"/api/media?limit=60&q=lantern"}},
		{"media tag", []string{"/api/media?limit=60&tag=mood-3"}},
		{"media saved view", []string{"/api/media?limit=60&kind=image&verdict=star&tag=outdoor"}},
		{"media lora", []string{"/api/media?limit=60&lora=style-4"}},
		{"media compared", []string{"/api/media?limit=60&comparison=compared"}},
		{"media sort starred", []string{"/api/media?limit=60&sort=starred"}},
		{"sets", []string{"/api/sets?limit=60"}},
		{"sets most", []string{"/api/sets?limit=60&sort=most"}},
		{pageCounts, []string{"/api/gallery/counts?kind=image"}},
		{"timeline day", []string{"/api/gallery/timeline?period=day&timeZone=Australia%2FSydney"}},
		{"timeline month filtered", []string{"/api/gallery/timeline?period=month&timeZone=Australia%2FSydney"}},
		{"facets", []string{"/api/gallery/filters"}},
		{"facets filtered", []string{"/api/gallery/filters?kind=image"}},
		{afterChange, []string{"/api/gallery/filters"}},
		{"gallery views", []string{"/api/gallery/views"}},
		{"queue", []string{"/api/queue"}},
		{"jobs", []string{"/api/jobs"}},
		{"jobs pages 1-10", nil},
		{"jobs failed", []string{"/api/jobs?status=failed"}},
		{"jobs queued,running", []string{"/api/jobs?status=queued,running"}},
		{"library models", []string{"/api/library/models"}},
		{"library loras", []string{"/api/library/loras?model=" + model}},
		{"library styles", []string{"/api/library/templates/improve"}},
		{"library items loras", []string{"/api/library/items/loras"}},
		{"library items styles", []string{"/api/library/items/styles"}},
	}
	// Cold: the first request to each route after the server starts, in this order.
	cold := map[string]time.Duration{}
	for _, r := range routes {
		if r.paths != nil {
			cold[r.name], _ = get(r.paths[0])
		}
	}
	for i := range routes {
		if routes[i].paths != nil {
			continue
		}
		base, pages, field := "/api/media?limit=60", 20, "nextCursor"
		if strings.HasPrefix(routes[i].name, "jobs") {
			base, pages = "/api/jobs?limit=50", 10
		}
		next := ""
		for range pages {
			p := base
			if next != "" {
				p += "&cursor=" + url.QueryEscape(next)
			}
			routes[i].paths = append(routes[i].paths, p)
			var elapsed time.Duration
			var body []byte
			elapsed, body = get(p)
			if _, ok := cold[routes[i].name]; !ok {
				cold[routes[i].name] = elapsed
			}
			var page map[string]any
			if err := json.Unmarshal(body, &page); err != nil {
				t.Fatal(err)
			}
			next, _ = page[field].(string)
			if next == "" {
				t.Fatalf("%s ended early", routes[i].name)
			}
		}
	}
	const requests = 300
	var table strings.Builder
	fmt.Fprintf(&table, "\n%-26s %5s %9s %9s %9s %9s %9s\n", "route", "n", "cold", "p50", "p95", "p99", "max")
	for _, r := range routes {
		for i := range 10 {
			get(r.paths[i%len(r.paths)])
		}
		samples := make([]time.Duration, requests)
		for i := range requests {
			if r.name == afterChange {
				rate(i)
			}
			samples[i], _ = get(r.paths[i%len(r.paths)])
		}
		p99 := percentile(samples, 99)
		fmt.Fprintf(&table, "%-26s %5d %9s %9s %9s %9s %9s\n", r.name, requests, round(cold[r.name]),
			round(percentile(samples, 50)), round(percentile(samples, 95)), round(p99), round(samples[len(samples)-1]))
		budget := 100 * time.Millisecond
		if r.name == afterChange || r.name == pageCounts {
			budget = 150 * time.Millisecond
		}
		if p99 >= budget {
			t.Errorf("%s p99 missed the %s budget", r.name, budget)
		}
	}
	t.Log(table.String())
}

func round(d time.Duration) time.Duration {
	if d < time.Millisecond {
		return d.Round(10 * time.Microsecond)
	}
	return d.Round(100 * time.Microsecond)
}

// conditions logs what the measurement ran on and over.
func conditions(t *testing.T, path string, seeded time.Duration) {
	cpu := "unknown"
	if f, err := os.Open("/proc/cpuinfo"); err == nil {
		scanner := bufio.NewScanner(f)
		for scanner.Scan() {
			if name, ok := strings.CutPrefix(scanner.Text(), "model name"); ok {
				cpu = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(name), ":"))
				break
			}
		}
		f.Close()
	}
	db, err := testsqlite.OpenAt(t.Context(), path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var version, journal string
	var synchronous, cache, mmap int
	counts := map[string]int{}
	err = db.Read(t.Context(), func(tx *sql.Tx) error {
		if err := tx.QueryRow("SELECT sqlite_version()").Scan(&version); err != nil {
			return err
		}
		if err := tx.QueryRow("PRAGMA journal_mode").Scan(&journal); err != nil {
			return err
		}
		for pragma, out := range map[string]*int{"synchronous": &synchronous, "cache_size": &cache, "mmap_size": &mmap} {
			if err := tx.QueryRow("PRAGMA " + pragma).Scan(out); err != nil {
				return err
			}
		}
		for _, table := range []string{"media", "media_tags", "media_loras", "media_verdicts", "media_shares", "sets", "jobs",
			"prompt_history", "comparisons", "comparison_variants", "library_items", "model_capabilities"} {
			var n int
			if err := tx.QueryRow("SELECT count(*) FROM " + table).Scan(&n); err != nil {
				return err
			}
			counts[table] = n
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("CPU %s, GOMAXPROCS=%d, %s, SQLite %s (modernc), journal=%s synchronous=%d cache_size=%d mmap_size=%d, "+
		"4 read connections, database %.1f MiB seeded in %s, rows %v; sequential requests over loopback HTTP, OS page cache warm",
		cpu, runtime.GOMAXPROCS(0), runtime.Version(), version, journal, synchronous, cache, mmap,
		float64(info.Size())/(1<<20), seeded.Round(time.Millisecond), counts)
}
