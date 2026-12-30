package queue

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/store"
)

func TestDefaultSizeTakesAnEditsLastPictureShape(t *testing.T) {
	t.Parallel()
	f := newAffinityFixture(t)
	ctx := t.Context()
	picture := store.Media{AccountID: f.account.ID, Kind: "image", Path: "portrait.png", Width: 768, Height: 1024, MIME: "image/png"}
	if _, err := f.q.db.IngestMedia(ctx, picture.Path, &picture); err != nil {
		t.Fatal(err)
	}
	f.q.SetPrepare(func(_ context.Context, _ store.Account, _ *store.Job, params map[string]json.RawMessage) error {
		if params["size"] == nil {
			params["size"] = json.RawMessage(`"1024x1024"`)
		}
		return nil
	})
	sizeOf := func(request string, references ...store.Reference) string {
		job, err := f.q.Prepare(ctx, f.account, store.Job{Kind: "image", Model: "warm", Request: []byte(request), References: references})
		if err != nil {
			t.Fatal(err)
		}
		var got struct{ Size string }
		if err := json.Unmarshal(job.Request, &got); err != nil {
			t.Fatal(err)
		}
		return got.Size
	}
	edit := store.Reference{ID: picture.ID}
	if got := sizeOf(`{"prompt":"a gum tree"}`, edit); got != "880x1168" {
		t.Errorf("an edit's default size is %s", got)
	}
	if got := sizeOf(`{"prompt":"a gum tree","size":"1024x1024"}`, edit); got != "1024x1024" {
		t.Errorf("an edit's chosen size became %s", got)
	}
	if got := sizeOf(`{"prompt":"a gum tree"}`); got != "1024x1024" {
		t.Errorf("a default size without a picture became %s", got)
	}
}

// A clip that starts from a picture takes its shape, and an extension its clip's resolution as well
// where the same model made it.
func TestAClipIsFramedByItsPicture(t *testing.T) {
	t.Parallel()
	f := newAffinityFixture(t)
	ctx := t.Context()
	save := func(item store.Media) int64 {
		item.AccountID = f.account.ID
		if _, err := f.q.db.IngestMedia(ctx, item.Path, &item); err != nil {
			t.Fatal(err)
		}
		return item.ID
	}
	frame := save(store.Media{Kind: "image", Path: "frame.png", Width: 832, Height: 480, MIME: "image/png"})
	small := save(store.Media{Kind: "video", Path: "small.mp4", Width: 832, Height: 480, MIME: "video/mp4", Model: "clip", Settings: store.Settings{Size: "848x480"}})
	usual := save(store.Media{Kind: "video", Path: "usual.mp4", Width: 832, Height: 480, MIME: "video/mp4", Model: "clip"})
	for _, c := range []struct {
		action, model string
		parent        int64
		request, want string
	}{
		{"animate", "clip", frame, `{}`, `{"target":{"aspect_ratio":"26:15"}}`},
		{"animate", "clip", frame, `{"size":"1360x768"}`, `{"size":"1360x768"}`},
		{"extend", "clip", small, `{}`, `{"size":"832x480"}`},
		{"extend", "clip", small, `{"size":"1360x768"}`, `{"size":"1360x768"}`},
		{"extend", "clip", usual, `{}`, `{"target":{"aspect_ratio":"26:15"}}`},
		{"extend", "other", small, `{}`, `{"target":{"aspect_ratio":"26:15"}}`},
	} {
		params := requestParams([]byte(c.request))
		f.q.frameVideo(ctx, f.account.ID, store.Job{Kind: "video", Model: c.model, Action: c.action, ParentID: &c.parent,
			References: []store.Reference{{ID: frame, Role: "start"}}}, params)
		if got, _ := json.Marshal(params); string(got) != c.want {
			t.Errorf("%s of %d on %s with %s was framed %s, want %s", c.action, c.parent, c.model, c.request, got, c.want)
		}
	}
}

// A model that needs about four megapixels never runs under them: a smaller size asked for is refused,
// and one that comes with a run made again is lifted. A bulk run it can't draft is no draft.
func TestAnImageNeverRunsUnderItsModelsFewestPixels(t *testing.T) {
	t.Parallel()
	f := newAffinityFixture(t)
	ctx := t.Context()
	if err := f.q.db.SaveModelCapabilities(ctx, map[string]json.RawMessage{"warm": json.RawMessage(
		`{"image_generation":true,"image_edit":true,"image_default_size":"2048x2048","image_max_output_pixels":4194304,"image_size_multiple":32}`)}); err != nil {
		t.Fatal(err)
	}
	if err := f.q.db.SaveModelMinPixels(ctx, map[string]int{"warm": 2048 * 2048}); err != nil {
		t.Fatal(err)
	}
	bulk := 10
	if _, err := f.q.db.PatchPreferences(ctx, f.account.ID, store.Preferences{DraftBulkMin: &bulk}); err != nil {
		t.Fatal(err)
	}
	picture := store.Media{AccountID: f.account.ID, Kind: "image", Path: "old.png", Width: 832, Height: 1248, MIME: "image/png", Model: "warm", Prompt: "a gum tree",
		Settings: store.Settings{Size: "832x1248"}}
	if _, err := f.q.db.IngestMedia(ctx, picture.Path, &picture); err != nil {
		t.Fatal(err)
	}
	again, err := f.q.ReuseJob(ctx, picture, Reuse{})
	if err != nil {
		t.Fatal(err)
	}
	sized := func(size string) store.Job {
		return store.Job{Kind: "image", Model: "warm", Request: []byte(`{"prompt":"a gum tree","size":"` + size + `"}`)}
	}
	dreamt, retried, drafted := sized("832x1248"), sized("832x1248"), sized("832x1248")
	dreamt.Origin, retried.RetryOf, drafted.Draft = "dream", 1, true
	for name, c := range map[string]struct {
		job    store.Job
		images int
		want   string
	}{
		"one the model makes":              {sized("2048x2048"), 0, "2048x2048"},
		"a shape rounded down":             {sized("1664x2496"), 0, "1664x2496"},
		"a wide shape":                     {sized("2720x1536"), 0, "2720x1536"},
		"a bulk run":                       {sized("1664x2496"), 10, "1664x2496"},
		"a bulk run at the default":        {store.Job{Kind: "image", Model: "warm", Request: []byte(`{"prompt":"a gum tree","n":10}`)}, 10, ""},
		"an older item made again":         {again, 0, "1664x2496"},
		"an older item made again in bulk": {again, 10, "1664x2496"},
		"Dream's":                          {dreamt, 0, "1664x2496"},
		"a retry":                          {retried, 0, "1664x2496"},
		"a draft from a smaller model":     {drafted, 0, "1664x2496"},
	} {
		job, err := f.q.prepare(ctx, f.account, c.job, c.images)
		if err != nil {
			t.Errorf("%s: %v", name, err)
			continue
		}
		var got struct{ Size string }
		if err := json.Unmarshal(job.Request, &got); err != nil || got.Size != c.want || job.Draft {
			t.Errorf("%s runs at %q, draft %v, want %q: %v", name, got.Size, job.Draft, c.want, err)
		}
	}
	for _, size := range []string{"832x1248", "1024x1024", "1536x2304"} {
		for _, images := range []int{0, 10} {
			var field failures.FieldError
			if _, err := f.q.prepare(ctx, f.account, sized(size), images); !errors.Is(err, failures.ErrInvalidJob) || !errors.As(err, &field) || field.Field != "request.size" {
				t.Errorf("%s in a run of %d: %v", size, images, err)
			}
		}
	}
	// Nor does one its card had no memory for run smaller than its model makes.
	failed := sized("2048x2048")
	failed.AccountID, failed.Status = f.account.ID, "failed"
	batch, err := f.q.db.CreateJobBatch(ctx, []store.Job{failed}, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	saved := batch[0]
	if err := f.q.db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE jobs SET status='failed' WHERE id=?", saved.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := f.q.RetrySmaller(ctx, f.account, saved.ID); !errors.Is(err, failures.ErrInvalidJob) {
		t.Errorf("a smaller retry: %v", err)
	}
	// With room above its fewest pixels, a size a step short of them takes the step.
	if err := f.q.db.SaveModelMinPixels(ctx, map[string]int{"warm": 1536 * 1536}); err != nil {
		t.Fatal(err)
	}
	for size, want := range map[string]string{"1535x1537": "1536x1536", "2048x2048": "2048x2048"} {
		job, err := f.q.prepare(ctx, f.account, sized(size), 0)
		if err != nil || !strings.Contains(string(job.Request), want) {
			t.Errorf("%s became %s, want %s: %v", size, job.Request, want, err)
		}
	}
	// One that can draft some of the way down does, and a draft run again stays one.
	job, err := f.q.prepare(ctx, f.account, sized("2048x2048"), 10)
	if err != nil || !job.Draft || !strings.Contains(string(job.Request), "1536x1536") {
		t.Fatalf("a bulk run became %s, draft %v: %v", job.Request, job.Draft, err)
	}
	if job, err = f.q.prepare(ctx, f.account, job, 0); err != nil || !job.Draft {
		t.Fatalf("a draft run again: draft %v, %v", job.Draft, err)
	}
}
