package httpapi_test

import (
	"fmt"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/store"
)

func TestProblemReportsSubmitAndTriage(t *testing.T) {
	t.Parallel()
	f := studio(t, t.TempDir(), "")

	// Validation rejects empty notes, empty batches and oversized fields.
	request(t, f, "POST", "/api/problems", `{"note":"   "}`, nil, 400).Body.Close()
	request(t, f, "POST", "/api/problems", `{"items":[]}`, nil, 400).Body.Close()
	request(t, f, "POST", "/api/problems", fmt.Sprintf(`{"note":%q}`, strings.Repeat("a", 1001)), nil, 400).Body.Close()

	// Single report submit.
	single := readJSON[[]store.ProblemReport](t, request(t, f, "POST", "/api/problems",
		`{"screen":"Images","route":"/images","build":"2026.12.19","device":"Desktop · 1440×900 @2x","note":"Toolbar clips on narrow window"}`, nil, 201))
	if len(single) != 1 || single[0].Note != "Toolbar clips on narrow window" || single[0].BatchID != "" || single[0].AccountName == "" {
		t.Fatalf("unexpected single report: %+v", single)
	}

	// Batch submit assigns a shared batchId.
	batch := readJSON[[]store.ProblemReport](t, request(t, f, "POST", "/api/problems", `{"items":[
		{"screen":"Videos · Viewer","route":"/videos/7","target":"video:7","device":"Phone · 390×844 @3x","note":"Scrubber jumps back"},
		{"screen":"Settings · Workers","route":"/settings/workers","device":"Phone · 390×844 @3x","note":"Row overflows right edge"}
	]}`, nil, 201))
	if len(batch) != 2 || batch[0].BatchID == "" || batch[0].BatchID != batch[1].BatchID || batch[0].Target != "video:7" {
		t.Fatalf("unexpected batch reports: %+v", batch)
	}

	// Admin list returns newest first with account name.
	listed := readJSON[[]store.ProblemReport](t, request(t, f, "GET", "/api/admin/problems", "", nil, 200))
	if len(listed) != 3 || listed[0].ID != batch[1].ID || listed[2].ID != single[0].ID {
		t.Fatalf("wrong triage order: %+v", listed)
	}

	// Dismiss one report; missing ID returns 404.
	request(t, f, "DELETE", fmt.Sprintf("/api/admin/problems/%d", batch[0].ID), "", nil, 204).Body.Close()
	request(t, f, "DELETE", fmt.Sprintf("/api/admin/problems/%d", batch[0].ID), "", nil, 404).Body.Close()
	listed = readJSON[[]store.ProblemReport](t, request(t, f, "GET", "/api/admin/problems", "", nil, 200))
	if len(listed) != 2 {
		t.Fatalf("expected 2 reports after delete: %+v", listed)
	}

	// Non-admin can still submit problem reports, but admin triage endpoints return 403.
	exec(t, f, "UPDATE accounts SET role='user' WHERE id=1")
	nonAdmin := readJSON[[]store.ProblemReport](t, request(t, f, "POST", "/api/problems",
		`{"screen":"Chat","route":"/chat","note":"Composer lost focus"}`, nil, 201))
	if len(nonAdmin) != 1 {
		t.Fatalf("ordinary account could not submit problem: %+v", nonAdmin)
	}
	request(t, f, "GET", "/api/admin/problems", "", nil, 403).Body.Close()
	request(t, f, "DELETE", fmt.Sprintf("/api/admin/problems/%d", single[0].ID), "", nil, 403).Body.Close()
	request(t, f, "DELETE", "/api/admin/problems", "", nil, 403).Body.Close()

	// Restore admin and clear all.
	exec(t, f, "UPDATE accounts SET role='administrator' WHERE id=1")
	request(t, f, "DELETE", "/api/admin/problems", "", nil, 204).Body.Close()
	cleared := readJSON[[]store.ProblemReport](t, request(t, f, "GET", "/api/admin/problems", "", nil, 200))
	if len(cleared) != 0 {
		t.Fatalf("expected empty triage list after clear: %+v", cleared)
	}
}
