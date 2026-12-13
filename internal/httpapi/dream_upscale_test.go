package httpapi_test

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

func TestDreamUpscalesKeptResultsAtTheChosenScale(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := pluginStudio(t, upstream.URL, map[string]plugin.Plugin{"dream": dream.Plugin{}, "taste": taste.Plugin{}}, map[string]config.Plugin{
		"dream": {Enabled: true, Settings: map[string]any{"image-models": []string{radiancefake.ImageModel}, "image-daily-limit": 1}},
		"taste": {Enabled: true},
	})
	request(t, f, "PUT", dreamAPI+"/settings", `{"upscaleKept":"8x"}`, nil, 400).Body.Close()
	request(t, f, "PUT", dreamAPI+"/settings", `{"upscaleKept":"4x"}`, nil, 200).Body.Close()
	events := stream(t, f, "")
	request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"fixture-image","request":{"prompt":"a lantern in fog"}}`, nil, 202).Body.Close()
	var made struct {
		ID      int64
		Results []struct{ ID int64 }
	}
	if json.Unmarshal(eventOf(t, events, "job.done").data, &made) != nil || len(made.Results) != 1 {
		t.Fatal("the card's image was not made")
	}
	exec(t, f, `INSERT INTO dream_cards(account_id,format,members,kind,status,prompt,reason,created_at) VALUES (1,'single',1,'image','ready','a lantern in fog','New idea',1)`)
	exec(t, f, `INSERT INTO dream_jobs(card_id,job_id) VALUES (1,?)`, made.ID)
	request(t, f, "PUT", fmt.Sprintf("%s/cards/1/verdict", dreamAPI), `{"action":"keep"}`, nil, 204).Body.Close()

	// Once Dream runs and the account's own work is idle, it upscales the kept result as its own work.
	request(t, f, "PUT", dreamAPI+"/policy", `{"imageLimit":0,"videoLimit":0,"unseenLimit":60,"hardCeiling":true}`, nil, 200).Body.Close()
	request(t, f, "POST", dreamAPI+"/resume", "", nil, 200).Body.Close()
	var upscale store.Job
	if json.Unmarshal(eventOf(t, events, "job.done").data, &upscale) != nil || upscale.Kind != "upscale" || upscale.Origin != "dream" ||
		upscale.ParentID == nil || *upscale.ParentID != made.Results[0].ID || len(upscale.Results) != 1 {
		t.Fatalf("kept result's upscale: %+v", upscale)
	}
	source, err := f.db.Media(t.Context(), 1, made.Results[0].ID)
	copy, err2 := f.db.Media(t.Context(), 1, upscale.Results[0].ID)
	if err != nil || err2 != nil || source.UpscaleID == nil || *source.UpscaleID != copy.ID || copy.Width != 4*source.Width {
		t.Fatalf("source %+v, copy %+v: %v %v", source, copy, err, err2)
	}
}
