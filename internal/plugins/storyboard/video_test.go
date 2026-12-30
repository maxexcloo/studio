package storyboard_test

import (
	"encoding/json"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// joined waits for a storyboard's video to be made from its shots as they stand.
func joined(t *testing.T, f apitest.Fixture, path string) board {
	t.Helper()
	for deadline := time.Now().Add(30 * time.Second); time.Now().Before(deadline); time.Sleep(50 * time.Millisecond) {
		if b := send(t, f, "GET", path, "", 200); b.Video != nil && !b.VideoStale || b.VideoError != "" {
			return b
		}
	}
	t.Fatal("the video was never made")
	return board{}
}

// approved gives every shot a still and approves them all.
func approved(t *testing.T, f apitest.Fixture, path string) board {
	t.Helper()
	send(t, f, "POST", path+"/stills", `{}`, 200)
	var stills []int64
	for _, s := range drawn(t, f, path).Shots {
		stills = append(stills, s.Still.ID)
	}
	body, _ := json.Marshal(map[string]any{"stills": stills})
	return send(t, f, "PUT", path+"/approval", string(body), 200)
}

func clips(b board) []int64 {
	var ids []int64
	for _, s := range b.Shots {
		ids = append(ids, s.Clip.ID)
	}
	return ids
}

func plays(t *testing.T, f apitest.Fixture, b board) []int64 {
	t.Helper()
	item, err := f.DB.Items.Media(t.Context(), 1, b.Video.ID)
	if err != nil {
		t.Fatal(err)
	}
	var ids []int64
	for _, r := range item.Settings.References {
		ids = append(ids, r.ID)
	}
	return ids
}

// No clip starts before every still is approved; each then starts from its own, and they play in
// shot order through a reorder, a redo of one and a restart.
func TestAVideoWaitsForEveryApprovalAndPlaysInOrder(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	f := studio(t, dir)
	made := send(t, f, "POST", boards, `{"title":"Pier","shots":[{"prompt":"A pier","seconds":2},{"prompt":"A gull","seconds":2}]}`, 201)
	path := fmt.Sprintf("%s/%d", boards, made.ID)
	apitest.Request(t, f, "POST", path+"/video", `{}`, nil, 409).Body.Close()
	send(t, f, "POST", path+"/stills", `{}`, 200)
	b := drawn(t, f, path)
	send(t, f, "PUT", path+"/approval", fmt.Sprintf(`{"stills":[%d]}`, b.Shots[0].Still.ID), 200)
	for _, body := range []string{`{}`, fmt.Sprintf(`{"shots":[%d]}`, made.Shots[0].ID)} {
		apitest.Request(t, f, "POST", path+"/video", body, nil, 409).Body.Close()
	}
	send(t, f, "PUT", path+"/approval", fmt.Sprintf(`{"stills":[%d]}`, b.Shots[1].Still.ID), 200)

	queued := send(t, f, "POST", path+"/video", `{}`, 200)
	for i, s := range queued.Shots {
		if s.ClipJob == nil {
			t.Fatalf("shot %d has no clip under way: %+v", i, s)
		}
		if refs := apitest.ReferencesOf(t, f, s.ClipJob.ID); len(refs) != 1 || refs[0].ID != s.Still.ID || refs[0].Role != "start" {
			t.Fatalf("shot %d doesn't start from its still: %+v", i, refs)
		}
	}
	first := joined(t, f, path)
	if first.VideoError != "" || !slices.Equal(plays(t, f, first), clips(first)) {
		t.Fatalf("joined: %+v", first)
	}
	apitest.Request(t, f, "POST", path+"/video", `{}`, nil, 409).Body.Close()

	// A new order only joins again.
	order := send(t, f, "PUT", path+"/order", fmt.Sprintf(`{"shots":[%d,%d]}`, made.Shots[1].ID, made.Shots[0].ID), 200)
	if !order.VideoStale || order.Shots[0].ClipStale {
		t.Fatalf("after a move: %+v", order)
	}
	send(t, f, "POST", path+"/video", `{}`, 200)
	moved := joined(t, f, path)
	if want := []int64{clips(first)[1], clips(first)[0]}; !slices.Equal(plays(t, f, moved), want) {
		t.Fatalf("after a move it plays %v, not %v", plays(t, f, moved), want)
	}

	// Redoing one clip leaves the other.
	send(t, f, "POST", path+"/video", fmt.Sprintf(`{"shots":[%d]}`, made.Shots[0].ID), 200)
	redone := joined(t, f, path)
	if redone.Shots[0].Clip.ID != moved.Shots[0].Clip.ID || redone.Shots[1].Clip.ID == moved.Shots[1].Clip.ID || !slices.Equal(plays(t, f, redone), clips(redone)) {
		t.Fatalf("after a redo: %+v", redone)
	}

	// A new length needs a new clip but no new still; new words need both.
	shot := func(at int) string { return fmt.Sprintf("%s/shots/%d", path, made.Shots[at].ID) }
	if b := send(t, f, "PATCH", shot(1), `{"seconds":3}`, 200); !b.Shots[0].ClipStale || !b.Shots[0].Approved || b.Shots[1].ClipStale || !b.VideoStale {
		t.Fatalf("after a new length: %+v", b)
	}
	if b := send(t, f, "PATCH", shot(0), `{"prompt":"A long pier"}`, 200); !b.Shots[1].ClipStale || b.Shots[1].Approved {
		t.Fatalf("after new words: %+v", b)
	}
	apitest.Request(t, f, "POST", path+"/video", `{}`, nil, 409).Body.Close()
}

// A shot shows the length its video model makes of the one asked for, then its clip's own, and the
// list and total agree.
func TestAShotSaysHowLongItComesOut(t *testing.T) {
	t.Parallel()
	f := studio(t, t.TempDir())
	made := send(t, f, "POST", boards, fmt.Sprintf(`{"title":"Pier","videoModel":%q,"shots":[{"prompt":"A pier","seconds":1},{"prompt":"A gull","seconds":1}]}`, radiancefake.VideoModel), 201)
	path := fmt.Sprintf("%s/%d", boards, made.ID)
	says := func(b board, shot, total float64) {
		t.Helper()
		list := apitest.ReadJSON[[]struct{ Length float64 }](t, apitest.Request(t, f, "GET", boards, "", nil, 200))
		if b.Shots[1].Seconds != 1 || b.Shots[1].Length != shot || b.Length != total || list[0].Length != total {
			t.Fatalf("want %v and %v in all: %+v, listed %+v", shot, total, b, list)
		}
	}
	// 17 frames at 16 a second, then 25 at 23.976. The first makes up to 161 frames, 10 s.
	says(made, 1.06, 2.13)
	if len(made.Lengths) != 10 || made.Lengths[0] != 1.06 {
		t.Fatalf("lengths: %v", made.Lengths)
	}
	says(send(t, f, "PATCH", path, fmt.Sprintf(`{"videoModel":%q}`, radiancefake.FramesVideoModel), 200), 1.04, 2.09)
	// A model Radiance doesn't list leaves the length asked for.
	says(send(t, f, "PATCH", path, `{"videoModel":"gone"}`, 200), 1, 2)

	send(t, f, "PATCH", path, fmt.Sprintf(`{"videoModel":%q}`, radiancefake.VideoModel), 200)
	approved(t, f, path)
	send(t, f, "POST", path+"/video", `{}`, 200)
	joined(t, f, path)
	apitest.Exec(t, f, "UPDATE media SET duration=1.5 WHERE id IN (SELECT m.id FROM storyboard_shots t JOIN media m ON m.job_id=t.clip_job)")
	says(send(t, f, "GET", path, "", 200), 1.5, 3)
	says(send(t, f, "PATCH", fmt.Sprintf("%s/shots/%d", path, made.Shots[0].ID), `{"seconds":2}`, 200), 1.5, 3.56)
}

// Clips made just before Studio stopped are joined when it starts again, and a lone clip is the video.
func TestAVideoIsFinishedAfterARestart(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	f := studio(t, dir)
	made := send(t, f, "POST", boards, `{"shots":[{"prompt":"A pier","seconds":2},{"prompt":"A gull","seconds":2}]}`, 201)
	path := fmt.Sprintf("%s/%d", boards, made.ID)
	approved(t, f, path)
	send(t, f, "POST", path+"/video", `{}`, 200)
	first := joined(t, f, path)
	// It stopped between joining the clips and noting the video, which isn't made twice.
	apitest.Exec(t, f, "UPDATE storyboards SET video=NULL,joining=1")
	again := studio(t, dir)
	if b := joined(t, again, path); b.VideoError != "" || b.Video.ID != first.Video.ID {
		t.Fatalf("after a restart: %+v", b)
	}
	// Deleting the one shot the video still waited for finishes it.
	apitest.Exec(t, again, "UPDATE storyboards SET joining=1")
	apitest.Exec(t, again, fmt.Sprintf("UPDATE storyboard_shots SET clip_stale=1 WHERE id=%d", made.Shots[1].ID))
	send(t, again, "DELETE", fmt.Sprintf("%s/shots/%d", path, made.Shots[1].ID), "", 200)
	if b := joined(t, again, path); b.Video.ID != b.Shots[0].Clip.ID {
		t.Fatalf("one shot: %+v", b)
	}
}

// A clip redone while the others are being joined is joined in its turn, not left waiting.
func TestAClipRedoneWhileJoiningIsJoined(t *testing.T) {
	t.Parallel()
	f := studio(t, t.TempDir())
	made := send(t, f, "POST", boards, `{"title":"Pier","shots":[{"prompt":"A pier","seconds":2},{"prompt":"A gull","seconds":2}]}`, 201)
	path := fmt.Sprintf("%s/%d", boards, made.ID)
	approved(t, f, path)
	redo := fmt.Sprintf(`{"shots":[%d]}`, made.Shots[0].ID)
	send(t, f, "POST", path+"/video", `{}`, 200)
	// A join can end between two looks, so each miss has another clip made to join.
	for range 10 {
		var b board
		for end := time.Now().Add(20 * time.Second); time.Now().Before(end); time.Sleep(time.Millisecond) {
			if b = send(t, f, "GET", path, "", 200); b.Joining || b.Video != nil && !b.VideoStale {
				break
			}
		}
		send(t, f, "POST", path+"/video", redo, 200)
		if !b.Joining {
			continue
		}
		last := joined(t, f, path)
		if last.VideoError != "" || last.Joining || last.Shots[0].Clip.ID == b.Shots[0].Clip.ID || !slices.Equal(plays(t, f, last), clips(last)) {
			t.Fatalf("after a redo while joining: %+v", last)
		}
		return
	}
	t.Fatal("no join was seen under way")
}
