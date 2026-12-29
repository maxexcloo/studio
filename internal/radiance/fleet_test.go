package radiance

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
)

// A model loads without holding anything up only where enough cards have its charge free.
func TestFleetFitsOnlyWithRoomOnEnoughCards(t *testing.T) {
	fleet := Fleet{Models: []FleetModel{{ID: "small", Charge: 8 << 30}, {ID: "wide", Charge: 8 << 30, TP: 2}, {ID: "new"}},
		Cards: []FleetCard{{Card: 0, FreeBytes: 10 << 30}, {Card: 1, FreeBytes: 2 << 30}}}
	if !fleet.Fits("small") || fleet.Fits("wide") || fleet.Fits("new") || fleet.Fits("missing") {
		t.Fatal("Fits should need the model's known charge free on as many cards as it spans")
	}
}

// Radiance's own words for a failed load are kept as last logged until the model opens.
func TestFleetReadsAndRemembersLoadErrors(t *testing.T) {
	t.Parallel()
	row := `"state":"failed","error_code":"insufficient_memory","error":"needs 30 GiB, ceiling 24 GiB"`
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprintf(w, `{"models":[{"id":"m",%s}]}`, row)
	}))
	defer server.Close()
	c := New(server.URL, "")
	fleet, err := c.FleetLoad(t.Context())
	if err != nil || fleet.Models[0].Error != "needs 30 GiB, ceiling 24 GiB" || c.failedLoads["m"] == "" {
		t.Fatalf("fleet %+v, logged %v: %v", fleet, c.failedLoads, err)
	}
	row = `"state":"resident"`
	if _, err := c.FleetLoad(t.Context()); err != nil || len(c.failedLoads) != 0 {
		t.Fatalf("once open, logged %v: %v", c.failedLoads, err)
	}
}
