package store

import (
	"encoding/json"
	"maps"
	"slices"
	"testing"
)

// The migration moves Studio's own settings out of each job's request into columns and
// job_references, keeping only what Radiance takes, and reads the listed settings once.
func TestMigrationSplitsJobRequests(t *testing.T) {
	ctx := t.Context()
	file := databaseBefore(t, "055",
		"INSERT INTO accounts(subject,name) VALUES ('local','Studio')",
		`INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,params,set_id,created_at)
			VALUES (1,'image','a.png',64,48,0,'image/png','','fixture','{}','',0),(1,'image','b.png',64,48,0,'image/png','','fixture','{}','',0)`,
		`INSERT INTO jobs(account_id,kind,provider,model,request,status,created_at,updated_at) VALUES
			(1,'image','radiance','fixture-image','{"prompt":"a gum tree @Ann","negative_prompt":"blur","n":2,"size":"1024x768","seed":42,"num_inference_steps":8,
				"loras":["ink:0.8",{"name":"odd"}],"loraTriggers":{"ink":["inky"]},"referenceIds":[1,2],"upscaleAfter":true,"enhance":"improve:tidy"}','done',0,0),
			(1,'video','radiance','fixture-video','{"prompt":"sway","seconds":"5","referenceIds":[1,{"id":2,"role":"end"},99],"referenceRoles":["start","","bogus"]}','queued',0,0),
			(1,'image','radiance','fixture-image','{"prompt":"wattle","seed":7,"size":"1024x1024","fallbackFrom":{"model":"grok-imagine-image","reason":"quota","message":"Cloud limit reached, ran locally on fixture-image"}}','done',0,0),
			(1,'video','cloud','grok-imagine-video','{"prompt":"surf","aspect_ratio":"16:9","duration":6,"seconds":6}','failed',0,0),
			(1,'upscale','radiance','fixture-upscale','{}','done',0,0)`)
	db, err := Open(ctx, file)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	jobs := map[int64]Job{}
	for id := int64(1); id <= 5; id++ {
		job, err := db.JobRequest(ctx, 1, id)
		if err != nil {
			t.Fatal(err)
		}
		var request map[string]json.RawMessage
		if err := json.Unmarshal(job.Request, &request); err != nil {
			t.Fatal(err)
		}
		for _, key := range []string{"enhance", "fallbackFrom", "loraTriggers", "referenceIds", "referenceRoles", "upscaleAfter"} {
			if _, ok := request[key]; ok {
				t.Fatalf("job %d's request kept %s: %s", id, key, job.Request)
			}
		}
		jobs[id] = job
	}
	image := jobs[1]
	s := image.RequestSummary
	if image.Prompt != "a gum tree @Ann" || *s.NegativePrompt != "blur" || *s.Count != 2 || *s.Size != "1024x768" || *s.Seed != "42" ||
		*s.Steps != 8 || !slices.Equal(s.Loras, []string{"ink:0.8"}) || !slices.Equal(s.References, []int64{1, 2}) ||
		!slices.Equal(image.References, []Reference{{1, "reference"}, {2, "reference"}}) || !image.UpscaleAfter || image.Enhance != "improve:tidy" ||
		!maps.EqualFunc(image.LoRATriggers, map[string][]string{"ink": {"inky"}}, slices.Equal) {
		t.Fatalf("the image job's settings were not moved: %+v %+v", image, s)
	}
	if video := jobs[2]; !slices.Equal(video.References, []Reference{{1, "start"}, {2, "end"}, {0, "start"}}) ||
		*video.RequestSummary.Seconds != "5" {
		t.Fatalf("the video job's references were not moved: %+v", video.References)
	}
	if fallback := jobs[3]; fallback.Fallback != "Cloud limit reached, ran locally on fixture-image" || *fallback.RequestSummary.Seed != "7" {
		t.Fatalf("the fallback was not moved: %+v", fallback)
	}
	if cloud := jobs[4]; *cloud.RequestSummary.AspectRatio != "16:9" || *cloud.RequestSummary.Seconds != "6" || len(cloud.References) != 0 {
		t.Fatalf("the cloud job's summary is wrong: %+v", cloud.RequestSummary)
	}
	if upscale := jobs[5]; upscale.Prompt != "" || upscale.RequestSummary.Size != nil || string(upscale.Request) != "{}" {
		t.Fatalf("the upscale job changed: %+v", upscale)
	}
	// Recent records a new job's prompts from its columns.
	if _, err := db.CreateJobBatch(ctx, []Job{{AccountID: 1, Kind: "image", Model: "fixture-image",
		Request: []byte(`{"prompt":"a new prompt","negative_prompt":"a new negative"}`)}}, nil, nil); err != nil {
		t.Fatal(err)
	}
	var recorded int
	if err := db.read.QueryRowContext(ctx, "SELECT count(*) FROM prompt_history WHERE prompt IN ('a new prompt','a new negative')").Scan(&recorded); err != nil || recorded != 2 {
		t.Fatalf("Recent recorded %d of the new job's prompts: %v", recorded, err)
	}
}
