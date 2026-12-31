package jobs_test

import (
	"database/sql"
	"errors"
	"maps"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/llm/h3"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// An image keeps each upscale as a copy, listed newest first and deleted with it, and one that
// finishes after its image was deleted is deleted too, rather than kept as a hidden copy for good.
func TestUpscalesKeepEachCopyAndFollowDeletedImage(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a, err := db.Accounts.SignIn(ctx, "owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	other, err := db.Accounts.SignIn(ctx, "other", "Other", false)
	if err != nil {
		t.Fatal(err)
	}
	var image int64
	if err := db.WriteDB.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at)
		VALUES (?,'image','a.png',64,64,0,'image/png','gum','m',0) RETURNING id`, a.ID).Scan(&image); err != nil {
		t.Fatal(err)
	}
	upscale := func(model string) jobs.Job {
		t.Helper()
		request := `{"scale":2}`
		if model == "swinir" {
			request = `{"target":256}`
		}
		var job int64
		if err := db.WriteDB.QueryRowContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,parent_id,status,action,created_at,updated_at)
			VALUES (?,'upscale',?,?,?,'running','upscale',0,0) RETURNING id`, a.ID, model, request, image).Scan(&job); err != nil {
			t.Fatal(err)
		}
		return jobs.Job{ID: job, AccountID: a.ID, Kind: "upscale", Request: []byte("{}")}
	}
	complete := func(j jobs.Job, path string, edge int) jobs.Job {
		t.Helper()
		done, err := db.Jobs.CompleteJob(ctx, j, []items.Media{{Kind: "image", Path: path, Width: edge, Height: edge, MIME: "image/png"}})
		if err != nil {
			t.Fatal(err)
		}
		return done
	}
	first := complete(upscale("realesrgan"), "b.png", 128)
	second := complete(upscale("swinir"), "c.png", 256)
	list, err := db.Items.Upscales(ctx, a.ID, image)
	if err != nil {
		t.Fatal(err)
	}
	want := []items.Upscale{
		{ID: second.Results[0].ID, Model: "swinir", Target: 256, Width: 256, Height: 256, CreatedAt: list[0].CreatedAt},
		{ID: first.Results[0].ID, Model: "realesrgan", Scale: 2, Width: 128, Height: 128, CreatedAt: list[1].CreatedAt},
	}
	if !slices.Equal(list, want) {
		t.Fatalf("upscales = %+v, want %+v", list, want)
	}
	if item, _ := db.Items.Media(ctx, a.ID, image); item.UpscaleID == nil || *item.UpscaleID != second.Results[0].ID || item.UpscaleWidth != 256 || item.UpscaleHeight != 256 {
		t.Fatalf("the latest upscale is %v at %d×%d", item.UpscaleID, item.UpscaleWidth, item.UpscaleHeight)
	}
	if _, err := db.Items.Upscales(ctx, other.ID, image); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("another account listed the upscales: %v", err)
	}
	// An earlier copy or the original can be shown instead, but never another item.
	if item, err := db.Items.ShowUpscale(ctx, a.ID, image, &first.Results[0].ID); err != nil || item.UpscaleID == nil || *item.UpscaleID != first.Results[0].ID {
		t.Fatalf("showing the first upscale = %v, %v", item.UpscaleID, err)
	}
	if item, err := db.Items.ShowUpscale(ctx, a.ID, image, nil); err != nil || item.UpscaleID != nil {
		t.Fatalf("showing the original = %v, %v", item.UpscaleID, err)
	}
	if _, err := db.Items.ShowUpscale(ctx, a.ID, image, &image); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("showed an item that isn't an upscale: %v", err)
	}
	if _, err := db.Items.ShowUpscale(ctx, a.ID, image, &second.Results[0].ID); err != nil {
		t.Fatal(err)
	}
	// Deleting the latest copy makes the one before it the latest.
	if _, err := db.Items.DeleteMedia(ctx, a.ID, second.Results[0].ID); err != nil {
		t.Fatal(err)
	}
	if item, _ := db.Items.Media(ctx, a.ID, image); item.UpscaleID == nil || *item.UpscaleID != first.Results[0].ID {
		t.Fatalf("after deleting the latest upscale, the latest is %v", item.UpscaleID)
	}
	third := complete(upscale("swinir"), "d.png", 256)
	late := upscale("swinir")
	if _, err := db.Items.DeleteMedia(ctx, a.ID, image); err != nil {
		t.Fatal(err)
	}
	for _, copy := range []jobs.Job{first, third} {
		if _, err := db.Items.Media(ctx, a.ID, copy.Results[0].ID); !errors.Is(err, sql.ErrNoRows) {
			t.Fatalf("deleting the image kept a copy: %v", err)
		}
	}
	if done := complete(late, "e.png", 256); len(done.Results) != 0 {
		t.Fatalf("an upscale of a deleted image was kept: %+v", done.Results)
	}
}

// The queue reads what a run asked for and how far each unfinished group has got from the summary
// and the queue state.
func TestQueueSummaryAndGroupProgress(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a, err := db.Accounts.SignIn(ctx, "owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	var refs []provenance.Reference
	for range 2 {
		var id int64
		if err := db.WriteDB.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at)
			VALUES (?,'image','a.png',1,1,0,'image/png','','m',0) RETURNING id`, a.ID).Scan(&id); err != nil {
			t.Fatal(err)
		}
		refs = append(refs, provenance.Reference{ID: id, Role: "reference"})
	}
	// A seed past the largest signed number is shown whole.
	for asked, want := range map[string]string{"9223372036854775807": "9223372036854775807", "9223372036854775808": "9223372036854775808",
		"18446744073709551615": "18446744073709551615"} {
		made, err := db.Jobs.CreateJobBatch(ctx, []jobs.Job{{AccountID: a.ID, Kind: "image", Model: "m", Request: []byte(`{"seed":` + asked + `}`)}}, nil, nil)
		if err != nil || len(made) != 1 {
			t.Fatal(made, err)
		}
		if got := made[0].RequestSummary; got == nil || got.Seed == nil || *got.Seed != want {
			t.Errorf("seed %s is listed as %+v", asked, got)
		}
		if _, err := db.WriteDB.ExecContext(ctx, "DELETE FROM jobs WHERE id=?", made[0].ID); err != nil {
			t.Fatal(err)
		}
	}
	asked := jobs.Job{AccountID: a.ID, Kind: "image", Model: "m", References: refs,
		Request: []byte(`{"prompt":"gum","negative_prompt":"blur","loras":["ink:0.8",3],"num_inference_steps":8,"seed":42,"seconds":5}`)}
	if _, err := db.Jobs.CreateJobBatch(ctx, []jobs.Job{asked}, nil, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := db.WriteDB.ExecContext(ctx, "UPDATE jobs SET status='done', group_id=1"); err != nil {
		t.Fatal(err)
	}
	// Group 1 has two done and work left; group 2's done job has nothing left to count towards.
	for _, job := range []struct {
		status string
		group  int
	}{{"done", 1}, {"running", 1}, {"queued", 1}, {"done", 2}} {
		if _, err := db.WriteDB.ExecContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,status,group_id,created_at,updated_at)
			VALUES (?,'image','m','{}',?,?,0,0)`, a.ID, job.status, job.group); err != nil {
			t.Fatal(err)
		}
	}
	jobs, err := db.Jobs.ListJobs(ctx, a.ID, 0, 1<<62, 10)
	if err != nil {
		t.Fatal(err)
	}
	summary := jobs[len(jobs)-1].RequestSummary
	if summary == nil || summary.NegativePrompt == nil || *summary.NegativePrompt != "blur" || *summary.Steps != 8 || *summary.Seed != "42" ||
		*summary.Seconds != "5" || !slices.Equal(summary.Loras, []string{"ink:0.8"}) || !slices.Equal(summary.References, []int64{refs[0].ID, refs[1].ID}) {
		t.Fatalf("summary left out what the run asked for: %+v", summary)
	}
	state, err := db.Jobs.QueueState(ctx, a.ID)
	if err != nil || !maps.Equal(state.Done, map[int64]int{1: 2}) {
		t.Fatalf("done counts: %+v %v", state.Done, err)
	}
}

// A job's title is what its prompt describes, without H3's prompt format.
func TestJobTitleDropsPromptFormat(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a, err := db.Accounts.SignIn(ctx, "owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	prompt := h3.FirstFrame + "\n\nintegrated_multimodal_description: [Shot 1] A harbour at dusk, gulls overhead."
	var id int64
	if err := db.WriteDB.QueryRowContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,prompt,status,created_at,updated_at)
		VALUES (?,'video','h3','{}',?,'queued',0,0) RETURNING id`, a.ID, prompt).Scan(&id); err != nil {
		t.Fatal(err)
	}
	job, err := db.Jobs.Job(ctx, a.ID, id)
	if err != nil || job.Title != "A harbour at dusk, gulls overhead." {
		t.Fatalf("title %q, %v", job.Title, err)
	}
	// A job given a title keeps it wherever it is read.
	if _, err := db.WriteDB.ExecContext(ctx, "UPDATE jobs SET result_title = 'Harbour at Dusk' WHERE id = ?", id); err != nil {
		t.Fatal(err)
	}
	if job, err := db.Jobs.Job(ctx, a.ID, id); err != nil || job.Title != "Harbour at Dusk" {
		t.Fatalf("given title %q, %v", job.Title, err)
	}
}

// A chat reply that queues its images in several calls makes one group, so the queue shows its
// running and waiting jobs together; another reply makes its own.
func TestARunsCallsShareOneGroup(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a, err := db.Accounts.SignIn(ctx, "owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	queue := func(run string) []jobs.Job {
		jobs := []jobs.Job{
			{AccountID: a.ID, Kind: "image", Model: "m", Origin: "chat", Run: run, Request: []byte(`{"prompt":"a lighthouse"}`)},
			{AccountID: a.ID, Kind: "image", Model: "m", Origin: "chat", Run: run, Request: []byte(`{"prompt":"a red bicycle"}`)},
		}
		saved, err := db.Jobs.CreateJobBatch(ctx, jobs, nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		return saved
	}
	first, second, other := queue("c:1"), queue("c:1"), queue("c:2")
	for _, j := range append(second, first[1]) {
		if j.GroupID != first[0].GroupID {
			t.Fatalf("job %d is in group %d, want the reply's %d", j.ID, j.GroupID, first[0].GroupID)
		}
	}
	if other[0].GroupID == first[0].GroupID {
		t.Fatal("another reply joined the first reply's group")
	}
}

// A chat run asked of several models is one set and a group for each model, whichever calls queue
// them; an MCP run, whose link shows a group, is one group.
func TestAChatRunIsAGroupForEachModel(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a, err := db.Accounts.SignIn(ctx, "owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	queue := func(jobs ...jobs.Job) []jobs.Job {
		t.Helper()
		for i := range jobs {
			jobs[i].AccountID, jobs[i].Kind, jobs[i].Request = a.ID, "image", []byte(`{"prompt":"a lighthouse"}`)
		}
		saved, err := db.Jobs.CreateJobBatch(ctx, jobs, nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		return saved
	}
	job := func(origin, model string) jobs.Job { return jobs.Job{Origin: origin, Run: "c:1", Model: model} }
	first := queue(job("chat", "m"), job("chat", "n"), job("chat", "m"), job("chat", "n"))
	if first[0].GroupID != first[2].GroupID || first[1].GroupID != first[3].GroupID || first[0].GroupID == first[1].GroupID || *first[0].SetID != *first[1].SetID {
		t.Fatalf("want one set and a group for each model: %+v", first)
	}
	// One of m's switched to o, whose own jobs then start a group rather than join m's.
	switched := job("chat", "o")
	switched.GroupID, switched.Fallback = first[0].GroupID, "Switched from M after a failure"
	queue(switched)
	later := queue(job("chat", "o"), job("chat", "n"))
	if later[0].GroupID != later[0].ID || later[1].GroupID != first[1].GroupID {
		t.Fatalf("a later call's groups: %+v", later)
	}
	if mcp := queue(job("mcp", "m"), job("mcp", "n")); mcp[0].GroupID != mcp[1].GroupID {
		t.Fatalf("an MCP run should be one group: %+v", mcp)
	}
}

// Waiting jobs move together anywhere in the account's line, taking the lane of the job they now
// follow, and the line shown is the one the queue starts: a video moved ahead of an image runs first.
// Dream's work can't move among a person's own.
func TestMoveWaitingPlacesJobsInTheLine(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a, err := db.Accounts.SignIn(ctx, "owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	add := func(kind, origin string) int64 {
		t.Helper()
		var id int64
		if err := db.WriteDB.QueryRowContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,status,origin,provider,created_at,updated_at)
			VALUES (?,?,'m','{}','queued',?,'radiance',0,0) RETURNING id`, a.ID, kind, origin).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	video, image, chat, dream := add("video", "composer"), add("image", "composer"), add("image", "chat"), add("video", "dream")
	line := func(jobs []jobs.Job) []int64 {
		ids := []int64{}
		for i, job := range jobs {
			if job.Line != i+1 {
				t.Fatalf("job %d shows line %d at %d", job.ID, job.Line, i+1)
			}
			ids = append(ids, job.ID)
		}
		return ids
	}
	waiting, err := db.Jobs.Waiting(ctx, a.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got, want := line(waiting), []int64{image, chat, video, dream}; !slices.Equal(got, want) {
		t.Fatalf("waiting %v, want %v", got, want)
	}
	if _, err := db.Jobs.MoveWaiting(ctx, a.ID, []int64{video}, 0); err != nil {
		t.Fatal(err)
	}
	videoJob, err := db.Jobs.Job(ctx, a.ID, video)
	if err != nil {
		t.Fatal(err)
	}
	if waits, err := db.Jobs.ImagesWait(ctx, videoJob, "[]"); err != nil || waits {
		t.Fatalf("the moved video waits for an image behind it: %v %v", waits, err)
	}
	// Dream's video waits for those images, so only the moved one is free to go and to hold a turn.
	if free, err := db.Jobs.VideosFree(ctx, []int64{video, dream}, "[]"); err != nil || !slices.Equal(free, []int64{video}) {
		t.Fatalf("videos free to go: %v %v, want %d", free, err, video)
	}
	if _, err := db.WriteDB.ExecContext(ctx, "UPDATE jobs SET model='d' WHERE id=?", dream); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		model, paused string
		want          bool
	}{{"m", "[]", true}, {"d", "[]", false}, {"d", `["m"]`, true}} {
		if waits, err := db.Jobs.ModelWaits(ctx, c.model, false, c.paused); err != nil || waits != c.want {
			t.Fatalf("model %s waits with %s paused: %v %v, want %v", c.model, c.paused, waits, err, c.want)
		}
	}
	moved, err := db.Jobs.MoveWaiting(ctx, a.ID, []int64{image, chat}, 1)
	if err != nil {
		t.Fatal(err)
	}
	if got, want := line(moved), []int64{video, image, chat, dream}; !slices.Equal(got, want) {
		t.Fatalf("moved %v, want %v", got, want)
	}
	if moved, err = db.Jobs.MoveWaiting(ctx, a.ID, []int64{chat}, 0); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Jobs.MoveWaiting(ctx, a.ID, []int64{dream}, 0); !errors.Is(err, accounts.ErrForbidden) {
		t.Fatalf("Dream's video moved among own work: %v", err)
	}
	later := add("image", "composer")
	if waiting, err = db.Jobs.Waiting(ctx, a.ID); err != nil {
		t.Fatal(err)
	}
	if got, want := line(waiting), []int64{chat, video, image, later, dream}; !slices.Equal(got, want) {
		t.Fatalf("after new work %v, want %v", got, want)
	}
	second := add("video", "dream")
	if moved, err = db.Jobs.MoveWaiting(ctx, a.ID, []int64{second}, 4); err != nil {
		t.Fatal(err)
	}
	if got, want := line(moved), []int64{chat, video, image, later, second, dream}; !slices.Equal(got, want) {
		t.Fatalf("Dream's work behind own work %v, want %v", got, want)
	}
}

// New Radiance images and videos join their lane's waiting jobs on the same model, or lead the lane
// while that model runs, unless a job a person moved waits there. Cloud work keeps its place.
func TestNewJobsJoinTheirModelInTheLine(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a, err := db.Accounts.SignIn(ctx, "owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	b, err := db.Accounts.SignIn(ctx, "other", "Other", false)
	if err != nil {
		t.Fatal(err)
	}
	names := map[int64]string{}
	add := func(account accounts.Account, name, kind, model, origin string, provider provenance.Provider) int64 {
		t.Helper()
		jobs, err := db.Jobs.CreateJobBatch(ctx, []jobs.Job{{AccountID: account.ID, Kind: kind, Model: model, Origin: origin, Provider: provider, Request: []byte(`{}`)}}, nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		names[jobs[0].ID] = name
		return jobs[0].ID
	}
	shows := func(when, want string) {
		t.Helper()
		waiting, err := db.Jobs.Waiting(ctx, a.ID)
		if err != nil {
			t.Fatal(err)
		}
		var got []string
		for _, job := range waiting {
			got = append(got, names[job.ID])
		}
		if line := strings.Join(got, " "); line != want {
			t.Errorf("%s, the line is %s, want %s", when, line, want)
		}
	}
	a1 := add(a, "a1", "image", "a", "", "")
	add(b, "other", "image", "b", "", "")
	add(a, "b1", "image", "b", "", "")
	add(a, "cloud1", "image", "c", "", provenance.ProviderCloud)
	add(a, "v1", "video", "a", "", "")
	add(a, "w1", "video", "b", "", "")
	add(a, "dream1", "image", "a", "dream", "")
	add(a, "chat1", "image", "a", "chat", "")
	add(a, "a2", "image", "a", "", "")
	add(a, "cloud2", "image", "c", "", provenance.ProviderCloud)
	add(a, "b2", "image", "b", "", "")
	add(a, "v2", "video", "a", "", "")
	add(a, "a3", "image", "a", "", "")
	shows("as jobs were added", "a1 a2 a3 b1 b2 cloud1 cloud2 chat1 v1 v2 w1 dream1")

	if _, err := db.WriteDB.ExecContext(ctx, `UPDATE jobs SET status=CASE id WHEN ?1 THEN 'running' ELSE 'done' END WHERE account_id=?2 AND model='a' AND kind='image' AND origin='composer'`, a1, a.ID); err != nil {
		t.Fatal(err)
	}
	add(a, "a4", "image", "a", "", "")
	add(a, "a5", "image", "a", "", "")
	shows("while its model runs", "a4 a5 b1 b2 cloud1 cloud2 chat1 v1 v2 w1 dream1")

	var b2 int64
	for id, name := range names {
		if name == "b2" {
			b2 = id
		}
	}
	if _, err := db.Jobs.MoveWaiting(ctx, a.ID, []int64{b2}, 0); err != nil {
		t.Fatal(err)
	}
	add(a, "a6", "image", "a", "", "")
	add(a, "v3", "video", "a", "", "")
	shows("in a lane a person reordered", "b2 a4 a5 b1 cloud1 cloud2 a6 chat1 v1 v2 v3 w1 dream1")
}

func TestJobHotPathIndexesAndGroupWaiting(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "studio.sqlite")
	db, err := testsqlite.OpenAt(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	a, err := db.Accounts.SignIn(ctx, "owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	err = db.Write(ctx, func(tx *sql.Tx) error {
		insert, err := tx.PrepareContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,status,group_id,count,started_at,created_at,updated_at)
			VALUES (?,'image','m','{}',?,?,?,?,0,0)`)
		if err != nil {
			return err
		}
		defer insert.Close()
		for i := range 400 {
			if _, err := insert.ExecContext(ctx, a.ID, "done", 1000+i, 1, int64(i+1)); err != nil {
				return err
			}
		}
		for _, row := range []struct {
			status string
			group  int64
			count  int
		}{
			{"queued", 10, 3},
			{"queued", 10, 2},
			{"running", 20, 4},
			{"failed", 30, 1},
		} {
			if _, err := insert.ExecContext(ctx, a.ID, row.status, row.group, row.count, nil); err != nil {
				return err
			}
		}
		return nil
	})
	db.Close()
	if err != nil {
		t.Fatal(err)
	}
	if db, err = testsqlite.OpenAt(ctx, path); err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	explain := func(query string, args ...any) string {
		t.Helper()
		rows, err := db.ReadDB.QueryContext(ctx, "EXPLAIN QUERY PLAN "+query, args...)
		if err != nil {
			t.Fatal(err)
		}
		steps, err := database.Collect(rows, func(rows *sql.Rows) (string, error) {
			var id, parent, unused int
			var detail string
			return detail, rows.Scan(&id, &parent, &unused, &detail)
		})
		if err != nil {
			t.Fatal(err)
		}
		return strings.Join(steps, "; ")
	}

	releasablePlan := explain(`SELECT id FROM jobs WHERE status='queued' AND NOT ` + jobs.HeldJobSQL + ` ORDER BY ` + jobs.LaneOf("jobs") + `,
		row_number() OVER (PARTITION BY account_id, ` + jobs.LaneOf("jobs") + ` ORDER BY ` + jobs.JobLine + `),
		(SELECT max(started_at) FROM jobs served WHERE served.account_id=jobs.account_id AND served.started_at IS NOT NULL) NULLS FIRST, ` + jobs.JobLine)
	if !strings.Contains(releasablePlan, "COVERING INDEX jobs_account_started") {
		t.Errorf("ReleasableAll should use COVERING INDEX jobs_account_started: %s", releasablePlan)
	}

	for name, tc := range map[string]struct {
		group    int64
		statuses []string
		index    string
	}{
		"open":   {statuses: []string{"queued", "running", "cancelling"}, index: "jobs_open"},
		"failed": {statuses: []string{"failed"}, index: "jobs_status"},
		"group":  {group: 10, index: "jobs_group"},
	} {
		filter, args, ok := jobs.ListJobsFilter(a.ID, tc.group, 1<<62, 20, tc.statuses...)
		if !ok {
			t.Fatalf("%s filter unexpectedly rejected", name)
		}
		if plan := explain("SELECT id FROM jobs "+filter, args...); !strings.Contains(plan, tc.index) {
			t.Errorf("ListJobs(%s) planned %q, want %q", name, plan, tc.index)
		}
	}

	counts, err := db.Jobs.GroupWaiting(ctx, a.ID, []int64{10, 20, 999})
	if err != nil {
		t.Fatal(err)
	}
	if !maps.Equal(counts, map[int64]int{10: 5}) {
		t.Fatalf("GroupWaiting = %v, want 5 waiting in group 10 alone", counts)
	}
}

// Only a running job's order may leave, and a job its provider refused or that moved to another may
// be sent again.
func TestAnOrderedJobIsNotSentAgain(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a, err := db.Accounts.SignIn(ctx, "owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	job := jobs.Job{AccountID: a.ID, Kind: "video", Provider: provenance.ProviderCloud, Model: "m", Request: []byte(`{"prompt":"a gum tree"}`)}
	if err := db.WriteDB.QueryRowContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,status,provider,created_at,updated_at)
		VALUES (?,'video','m','{}','cancelling','cloud',0,0) RETURNING id`, a.ID).Scan(&job.ID); err != nil {
		t.Fatal(err)
	}
	if err := db.Jobs.MarkOrdered(ctx, job.ID); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("a job being stopped may order: %v", err)
	}
	if _, err := db.WriteDB.ExecContext(ctx, "UPDATE jobs SET status='running' WHERE id=?", job.ID); err != nil {
		t.Fatal(err)
	}
	for name, clear := range map[string]func() error{
		"refused": func() error { return db.Jobs.ClearOrdered(ctx, job.ID) },
		"moved":   func() error { _, err := db.Jobs.RetargetJob(ctx, job); return err },
	} {
		if err := db.Jobs.MarkOrdered(ctx, job.ID); err != nil {
			t.Fatal(err)
		}
		if ordered, err := db.Jobs.Ordered(ctx, job.ID); err != nil || !ordered {
			t.Fatalf("%s: ordered %v: %v", name, ordered, err)
		}
		if again, err := db.Jobs.ClaimResubmit(ctx, job.ID); err != nil || again {
			t.Fatalf("%s: an ordered job may be sent again: %v", name, err)
		}
		if err := clear(); err != nil {
			t.Fatal(err)
		}
		if ordered, err := db.Jobs.Ordered(ctx, job.ID); err != nil || ordered {
			t.Fatalf("%s: still ordered: %v", name, err)
		}
	}
}

// The latest prompts are those of pictures and clips, newest first and each once however often it ran, or
// of one of the two where asked.
func TestLatestPromptsAreOfTheKindAskedFor(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a, err := db.Accounts.SignIn(ctx, "owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	for _, job := range []struct{ kind, prompt string }{{"image", "a pier"}, {"video", "a gull lands"}, {"audio", "waves"}, {"video", ""}, {"image", "a pier"}, {"video", "a gull lands"}, {"image", "a lamp"}} {
		if _, err := db.WriteDB.ExecContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,prompt,status,created_at,updated_at)
			VALUES (?,?,'m','{}',?,'done',0,0)`, a.ID, job.kind, job.prompt); err != nil {
			t.Fatal(err)
		}
	}
	for kind, want := range map[string][]string{"": {"a lamp", "a gull lands", "a pier"}, "video": {"a gull lands"}, "image": {"a lamp", "a pier"}} {
		var got []string
		if err := db.Read(ctx, func(tx *sql.Tx) (err error) {
			got, err = jobs.LatestPrompts(ctx, tx, a.ID, kind)
			return err
		}); err != nil || !slices.Equal(got, want) {
			t.Errorf("%q: %q, %v, want %q", kind, got, err, want)
		}
	}
}

// A job of a chat with Follow Guides off leaves out the guide but for its negative prompt, which one with
// no add-ons at all leaves out too.
func TestAJobTakesItsGuidesNegativeApartFromTheGuide(t *testing.T) {
	t.Parallel()
	for _, test := range []struct {
		addOns            []string
		follows, negative bool
	}{{nil, true, true}, {[]string{settings.AddOnGuides}, true, true}, {[]string{settings.AddOnGuideNegative}, false, true}, {[]string{}, false, false}} {
		job := jobs.Job{EnhanceAddOns: test.addOns}
		if job.FollowsGuides() != test.follows || job.TakesGuideNegative() != test.negative {
			t.Errorf("%q follows guides %v and takes their negative %v", test.addOns, job.FollowsGuides(), job.TakesGuideNegative())
		}
	}
}
