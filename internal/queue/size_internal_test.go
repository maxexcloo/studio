package queue

import (
	"context"
	"encoding/json"
	"testing"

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
