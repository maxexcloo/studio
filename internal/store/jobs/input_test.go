package jobs_test

import (
	"encoding/json"
	"reflect"
	"testing"

	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// A job input becomes Radiance's fields for its kind and provider, with Studio's own settings
// moved onto the job.
func TestJobInputMapsToRadianceFields(t *testing.T) {
	t.Parallel()
	var image, video jobs.JobInput
	err := json.Unmarshal([]byte(`{"prompt":"a gum tree","negative":"blur","steps":8,"guidance":3.5,"seed":7,"size":"1024x768",
		"count":2,"sampler":"euler","rebalance":"detail","served":"fixture-fast","mask":"data:image/png;base64,AA==","upscaleAfter":true,"upscaleModel":"fixture-upscale","upscaleSize":"2048","upscaleStrength":0.65,"enhance":"off",
		"loras":[{"name":"ink","strength":0.8,"triggers":["ohwx"]},{"name":"glow","strength":1}],"references":[{"id":3,"role":"reference"}]}`), &image)
	if err != nil {
		t.Fatal(err)
	}
	job := image.Job("image", "")
	var request map[string]any
	_ = json.Unmarshal(job.Request, &request)
	want := map[string]any{"prompt": "a gum tree", "negative_prompt": "blur", "num_inference_steps": 8.0, "guidance_scale": 3.5, "seed": 7.0,
		"size": "1024x768", "n": 2.0, "sampler": "euler", "rebalance": "detail", "mask": "data:image/png;base64,AA==", "loras": []any{"ink:0.8", "glow:1"}}
	if !reflect.DeepEqual(request, want) || job.Provider != provenance.ProviderRadiance || !reflect.DeepEqual(job.UpscaleAfter, &jobs.UpscaleAfter{"fixture-upscale", "2048", new(0.65)}) || job.Enhance != "off" ||
		!reflect.DeepEqual(job.LoRATriggers, map[string][]string{"ink": {"ohwx"}}) || !reflect.DeepEqual(job.References, []provenance.Reference{{ID: 3, Role: "reference"}}) {
		t.Fatalf("image job: %s %+v", job.Request, job)
	}
	if got := provenance.SettingsOf(job.Request, nil, nil).Rebalance; got != "detail" {
		t.Fatalf("a job's rebalance reads back as %v", got)
	}
	if err := json.Unmarshal([]byte(`{"prompt":"surf","seconds":6,"count":2,"aspect":"16:9"}`), &video); err != nil {
		t.Fatal(err)
	}
	if got := string(video.Job("video", provenance.ProviderCloud).Request); got != `{"aspect_ratio":"16:9","duration":6,"prompt":"surf"}` {
		t.Fatalf("cloud video request: %s", got)
	}
	if got := string(video.Job("video", provenance.ProviderRadiance).Request); got != `{"prompt":"surf","seconds":"6"}` {
		t.Fatalf("Radiance video request: %s", got)
	}
	if got := string((jobs.JobInput{Settings: provenance.Settings{Strength: new(0.65)}, Target: 2048}).Job("upscale", "").Request); got != `{"strength":0.65,"target":2048}` {
		t.Fatalf("upscale request: %s", got)
	}
}
