package jobrequest

import (
	"encoding/json"
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// Work that moves to another model keeps its size unless that model can't draw it.
func TestResizeLiftsASizeUnderTheModelsFloor(t *testing.T) {
	t.Parallel()
	card := radiance.Model{Capabilities: radiance.Capabilities{Image: true}}
	for floor, want := range map[int]string{0: `"1024x1024"`, 1536 * 1536: `"1536x1536"`} {
		card.Metadata.MinPixels = floor
		params := map[string]json.RawMessage{"size": json.RawMessage(`"1024x1024"`)}
		if Resize(card, params); string(params["size"]) != want {
			t.Errorf("a floor of %d made %s, want %s", floor, params["size"], want)
		}
	}
}

// Dream chooses its own sizes, however many images its card makes.
func TestDreamsRunsAreNotBulkDrafts(t *testing.T) {
	t.Parallel()
	job := jobs.Job{Kind: "image", Origin: "dream"}
	params := map[string]json.RawMessage{"size": json.RawMessage(`"2048x2048"`)}
	if err := (Fitter{}).applyDraftSize(t.Context(), accounts.Account{}, &job, params, 100); err != nil || job.Draft || string(params["size"]) != `"2048x2048"` {
		t.Errorf("Dream's run became %s, draft %v: %v", params["size"], job.Draft, err)
	}
}

// A clip that starts from a picture takes its shape, and an extension its clip's resolution as well
// where the same model made it.
func TestAClipIsFramedByItsPicture(t *testing.T) {
	t.Parallel()
	ctx, db := t.Context(), testsqlite.OpenStore(t)
	account, err := db.Accounts.Account(ctx, "a", "a")
	if err != nil {
		t.Fatal(err)
	}
	save := func(item items.Media) int64 {
		item.AccountID = account.ID
		if _, err := db.Items.IngestMedia(ctx, item.Path, &item); err != nil {
			t.Fatal(err)
		}
		return item.ID
	}
	frame := save(items.Media{Kind: "image", Path: "frame.png", Width: 832, Height: 480, MIME: "image/png"})
	small := save(items.Media{Kind: "video", Path: "small.mp4", Width: 832, Height: 480, MIME: "video/mp4", Model: "clip", Settings: provenance.Settings{Size: "848x480"}})
	usual := save(items.Media{Kind: "video", Path: "usual.mp4", Width: 832, Height: 480, MIME: "video/mp4", Model: "clip"})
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
		params := Params([]byte(c.request))
		NewFitter(db, nil).FrameVideo(ctx, account.ID, jobs.Job{Kind: "video", Model: c.model, Action: c.action, ParentID: &c.parent,
			References: []provenance.Reference{{ID: frame, Role: "start"}}}, params)
		if got, _ := json.Marshal(params); string(got) != c.want {
			t.Errorf("%s of %d on %s with %s was framed %s, want %s", c.action, c.parent, c.model, c.request, got, c.want)
		}
	}
}

func TestAJobMovingToAnotherModelTakesASizeThatModelMakes(t *testing.T) {
	t.Parallel()
	video, image := radiance.Model{}, radiance.Model{}
	video.Capabilities.Video = true
	image.Capabilities.Image, image.Capabilities.ImageMaxPixels, image.Capabilities.ImageSizeMultiple = true, 1024*1024, 16
	for _, c := range []struct {
		card       radiance.Model
		give, want string
	}{
		{video, `{"size":"1920x1088"}`, `{"size":"1920x1088"}`},
		{video, `{"prompt":"a gum tree"}`, `{"prompt":"a gum tree"}`},
		{image, `{"size":"2048x2048"}`, `{"size":"1024x1024"}`},
		{image, `{"size":"768x512"}`, `{"size":"768x512"}`},
	} {
		var params map[string]json.RawMessage
		if err := json.Unmarshal([]byte(c.give), &params); err != nil {
			t.Fatal(err)
		}
		Resize(c.card, params)
		if got, _ := json.Marshal(params); string(got) != c.want {
			t.Errorf("%s moved as %s, want %s", c.give, got, c.want)
		}
	}
}
