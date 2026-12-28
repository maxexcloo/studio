package chat

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"image"
	"image/png"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

func TestAFaultsPlaceComesFromTheVisionModelsBox(t *testing.T) {
	t.Parallel()
	reply, failure := "", error(nil)
	db, err := store.Open(t.Context(), t.TempDir()+"/studio.db")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	sighted := radiance.Model{ID: "cloud/sighted"}
	sighted.Capabilities.ImageInput = true
	s := &service{Services: plugin.Services{Store: db, Assistant: &radiance.Assistant{
		Model:       "cloud/sighted",
		CloudModels: func(context.Context) ([]radiance.Model, error) { return []radiance.Model{sighted}, nil },
		CloudChat: func(_ context.Context, _ string, messages []radiance.ChatMessage) (string, error) {
			if !strings.Contains(messages[0].Content, `"six fingers"`) || len(messages[0].Images) != 1 {
				t.Fatalf("asked %+v", messages)
			}
			return reply, failure
		},
	}}}
	for name, c := range map[string]struct {
		reply  string
		err    error
		status string
		area   *Area
	}{
		"a place gets a margin":     {`{"box":{"left":200,"top":300,"right":400,"bottom":400},"repair":"A hand."}`, nil, "found", &Area{17.6, 28.8, 42.4, 41.2}},
		"a small one gets more":     {`{"box":{"left":500,"top":500,"right":510,"bottom":510},"repair":"A hand."}`, nil, "found", &Area{49, 49, 52, 52}},
		"partly off is cut":         {`{"box":{"left":-50,"top":900,"right":100,"bottom":1200},"repair":"A hand."}`, nil, "found", &Area{0, 88.8, 11.2, 100}},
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
		reply, failure = c.reply, c.err
		got := s.locateImage(t.Context(), store.Account{}, "a portrait", "six fingers", "data:image/jpeg;base64,AA==")
		if got.Status != c.status || (got.Area == nil) != (c.area == nil) || got.Area != nil && *got.Area != *c.area || (got.Reason == "") != (c.status == "found") {
			t.Errorf("%s: %+v %+v", name, got, got.Area)
		}
	}
	reply, failure = "", radiance.ErrRefused
	if got := s.locateImage(t.Context(), store.Account{}, "a portrait", "six fingers", ""); !strings.Contains(got.Reason, "declined") {
		t.Errorf("a refusal reads %q", got.Reason)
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

// Chat holds an area's edit until the person has seen the place, and no other edit.
func TestChatAsksBeforeItEditsAnArea(t *testing.T) {
	t.Parallel()
	edit := (&service{}).tools()["edit"]
	if !asks(edit, `{"id":1,"change":"A hand.","area":{"left":1,"top":1,"right":9,"bottom":9}}`) || asks(edit, `{"id":1,"change":"Make it night"}`) {
		t.Fatal("only an area's edit waits for the person")
	}
	var schema struct{ Properties map[string]json.RawMessage }
	if err := json.Unmarshal(edit.InputSchema, &schema); err != nil || schema.Properties["area"] == nil {
		t.Fatalf("edit's schema: %v", err)
	}
}
