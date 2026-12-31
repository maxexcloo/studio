package assistant

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"image"
	"image/png"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/seeing"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
)

func TestAFaultsPlaceComesFromTheVisionModelsBox(t *testing.T) {
	t.Parallel()
	db, err := store.Open(t.Context(), t.TempDir()+"/studio.db")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	// Each call has a service and answer of its own, as two nulls end it with a look still out.
	locate := func(reply string, failure error) Inspection {
		s := cloudLooks(nil)
		s.Store = db
		s.Assistant.CloudChat = func(_ context.Context, _ string, messages []radiance.ChatMessage) (string, error) {
			if !strings.Contains(messages[0].Content, `"six fingers"`) || !strings.Contains(messages[0].Content, prompts.Instruct) || len(messages[0].Images) != 1 {
				t.Errorf("asked %+v", messages)
			}
			return reply, failure
		}
		return s.locateImage(t.Context(), accounts.Account{}, "a portrait", "six fingers", "data:image/jpeg;base64,AA==")
	}
	for name, c := range map[string]struct {
		reply  string
		err    error
		status string
		area   *Area
	}{
		"a place gets a margin":     {`{"box":{"left":200,"top":300,"right":400,"bottom":400},"repair":"A hand."}`, nil, "found", &Area{17, 27, 43, 43}},
		"a large one gets a share":  {`{"box":{"left":200,"top":100,"right":700,"bottom":600},"repair":"A hand."}`, nil, "found", &Area{14, 4, 76, 66}},
		"a small one gets more":     {`{"box":{"left":500,"top":500,"right":510,"bottom":510},"repair":"A hand."}`, nil, "found", &Area{47, 47, 54, 54}},
		"partly off is cut":         {`{"box":{"left":-50,"top":900,"right":100,"bottom":1200},"repair":"A hand."}`, nil, "found", &Area{0, 87, 13, 100}},
		"off the picture":           {`{"box":{"left":1100,"top":100,"right":1300,"bottom":200},"repair":""}`, nil, "not-found", nil},
		"edges the wrong way round": {`{"box":{"left":400,"top":100,"right":300,"bottom":200},"repair":""}`, nil, "not-found", nil},
		"nearly all of it":          {`{"box":{"left":10,"top":10,"right":990,"bottom":990},"repair":"A hand."}`, nil, "not-found", nil},
		"no fault there":            {`{"box":null,"repair":""}`, nil, "not-found", nil},
		"an edge left out":          {`{"box":{"left":10,"top":10,"right":90},"repair":""}`, nil, "not-found", nil},
		"no answer":                 {`I see a hand.`, nil, "unavailable", nil},
		"a refusal in words":        {`I'm sorry, but I can't help with that.`, nil, "unavailable", nil},
		"a refusal":                 {"", radiance.ErrRefused, "unavailable", nil},
		"a failure":                 {"", errors.New("upstream said 400: invalid image_url"), "unavailable", nil},
	} {
		got := locate(c.reply, c.err)
		if got.Status != c.status || (got.Area == nil) != (c.area == nil) || got.Area != nil && *got.Area != *c.area || (got.Reason == "") != (c.status == "found") {
			t.Errorf("%s: %+v %+v", name, got, got.Area)
		}
	}
	sign := `{"box":{"left":200,"top":300,"right":400,"bottom":400},"repair":"Change the word \"BRAED\" to \"BREAD\", spelled B-R-E-A-D."}`
	if got := locate(sign, nil); got.Repair != `Change the word "BRAED" to "BREAD", spelled B-R-E-A-D. `+seeing.KeepRest {
		t.Errorf("a misspelt sign is repaired by %q", got.Repair)
	}
	if got := locate("", radiance.ErrRefused); !strings.Contains(got.Reason, "declined") {
		t.Errorf("a refusal reads %q", got.Reason)
	}
}

// cloudLooks is a service whose cloud model answers each look in turn from look, given its number
// from 1.
func cloudLooks(look func(ctx context.Context, n int) (string, error)) *Service {
	sighted := radiance.Model{ID: "cloud/sighted"}
	sighted.Capabilities.ImageInput = true
	var n atomic.Int32
	return New(plugin.Services{Assistant: &choosing.Assistant{
		Model:       "cloud/sighted",
		CloudModels: func(context.Context) ([]radiance.Model, error) { return []radiance.Model{sighted}, nil },
		CloudChat: func(ctx context.Context, _ string, _ []radiance.ChatMessage) (string, error) {
			return look(ctx, int(n.Add(1)))
		},
	}})
}

// A soft edge stays within half the least margin of the picture the run reads, and the composer's most.
func TestARepairsEdgeSuitsThePictureItReads(t *testing.T) {
	t.Parallel()
	for want, item := range map[int64]items.Media{
		1:        {Width: 64, Height: 48},
		15:       {Width: 1536, Height: 1024},
		31:       {Width: 1024, Height: 1024, UpscaleWidth: 2048, UpscaleHeight: 2048},
		mostSoft: {Width: 8000, Height: 6000},
	} {
		if got := softness(item); got != want {
			t.Errorf("%d × %d is softened by %d, want %d", item.Width, item.Height, got, want)
		}
	}
}

func TestAnAreasMaskIsWhiteThereAlone(t *testing.T) {
	t.Parallel()
	url, err := Area{25, 50, 75, 100}.mask(40, 20)
	if err != nil {
		t.Fatal(err)
	}
	data, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(url, "data:image/png;base64,"))
	if err != nil {
		t.Fatal(err)
	}
	mask, err := png.Decode(bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	if mask.Bounds().Size() != image.Pt(40, 20) {
		t.Fatalf("the mask is %v", mask.Bounds())
	}
	for at, white := range map[image.Point]bool{{10, 10}: true, {29, 19}: true, {9, 10}: false, {30, 15}: false, {20, 9}: false} {
		if y, _, _, _ := mask.At(at.X, at.Y).RGBA(); (y != 0) != white {
			t.Errorf("at %v the mask is %d", at, y)
		}
	}
}
