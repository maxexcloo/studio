package radiance

import "testing"

// A model loads without holding anything up only where enough cards have its charge free.
func TestFleetFitsOnlyWithRoomOnEnoughCards(t *testing.T) {
	fleet := Fleet{Models: []FleetModel{{ID: "small", Charge: 8 << 30}, {ID: "wide", Charge: 8 << 30, TP: 2}, {ID: "new"}},
		Cards: []FleetCard{{Card: 0, FreeBytes: 10 << 30}, {Card: 1, FreeBytes: 2 << 30}}}
	if !fleet.Fits("small") || fleet.Fits("wide") || fleet.Fits("new") || fleet.Fits("missing") {
		t.Fatal("Fits should need the model's known charge free on as many cards as it spans")
	}
}
