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

func TestVideoAspectFollowsItsPicture(t *testing.T) {
	t.Parallel()
	if got := aspectOf(832, 1248); got != "2:3" {
		t.Fatalf("a portrait picture should ask for a portrait clip: %s", got)
	}
}
