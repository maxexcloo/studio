package httpapi_test

import "testing"

func TestPerformanceReportsKeepTheLatest(t *testing.T) {
	f := studio(t, t.TempDir(), "")
	for range 201 {
		request(t, f, "POST", "/api/diagnostics/performance", `{"path":"/images","frames":120,"frameP95":18.5}`, nil, 204).Body.Close()
	}
	type report struct {
		Path     string
		Account  string
		FrameP95 float64
	}
	got := readJSON[[]report](t, request(t, f, "GET", "/api/diagnostics/performance", "", nil, 200))
	if len(got) != 200 || got[0] != (report{"/images", got[0].Account, 18.5}) || got[0].Account == "" {
		t.Fatalf("wrong reports: %d %+v", len(got), got[0])
	}
}
