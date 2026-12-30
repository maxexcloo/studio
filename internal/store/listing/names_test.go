package listing_test

import (
	"fmt"
	"maps"
	"path/filepath"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/listing"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// TestMediaNamesResolveEveryLegacySpelling checks that a record's id, a former id, a pool member and
// a LoRA file name all name the record, once, while an unknown spelling shows as stored.
func TestMediaNamesResolveEveryLegacySpelling(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	account, err := db.Accounts.Account(ctx, "names", "Names")
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Models.ReplaceLibraryNames(ctx, []models.LibraryName{
		{Kind: "model", Alias: "lighthouse", ID: "lighthouse", Name: "Lighthouse"},
		{Kind: "model", Alias: "image-lighthouse-fast", ID: "lighthouse", Name: "Lighthouse"},
		{Kind: "model", Alias: "lighthouse-1card", ID: "lighthouse", Name: "Lighthouse"},
		{Kind: "lora", Alias: "film-grain", ID: "film-grain", Name: "Film Grain"},
		{Kind: "lora", Alias: "film-grain.safetensors", ID: "film-grain", Name: "Film Grain"},
	}); err != nil {
		t.Fatal(err)
	}
	add := func(model string, loras ...string) items.Media {
		m := items.Media{AccountID: account.ID, Kind: "image", Path: fmt.Sprintf("%s-%d.png", model, len(loras)), Width: 64, Height: 64,
			MIME: "image/png", Prompt: "a red bicycle", Model: model}
		for _, name := range loras {
			m.Settings.LoRAs = append(m.Settings.LoRAs, provenance.LoRA{Name: name, Strength: 1})
		}
		if _, err := db.Items.IngestMedia(ctx, m.Path, &m); err != nil {
			t.Fatal(err)
		}
		return m
	}
	for _, model := range []string{"lighthouse", "image-lighthouse-fast", "lighthouse-1card"} {
		if m := add(model, "film-grain.safetensors"); m.ModelName != "Lighthouse" || m.LoRANames["film-grain.safetensors"] != "Film Grain" {
			t.Fatalf("%s: %q %v", model, m.ModelName, m.LoRANames)
		}
	}
	unknown := add("custom:old-profile", "film-grain", "removed-style")
	if read, err := db.Items.Media(ctx, account.ID, unknown.ID); err != nil || read.ModelName != "custom:old-profile" ||
		!maps.Equal(read.LoRANames, map[string]string{"film-grain": "Film Grain", "removed-style": "removed-style"}) {
		t.Fatalf("unknown: %+v %v", read, err)
	}

	facets, err := db.Listing.Facets(ctx, account.ID, listing.GalleryFilter{})
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(facets.Models, []listing.FacetValue{{Value: "lighthouse", Count: 3, Label: "Lighthouse"}, {Value: "custom:old-profile", Count: 1, Label: "custom:old-profile"}}) ||
		!slices.Equal(facets.LoRAs, []listing.FacetValue{{Value: "film-grain", Count: 4, Label: "Film Grain"}, {Value: "removed-style", Count: 1, Label: "removed-style"}}) {
		t.Fatalf("facets: %+v %+v", facets.Models, facets.LoRAs)
	}
	for filter, want := range map[*listing.GalleryFilter]int{
		{Models: []string{"lighthouse"}}: 3, {LoRAs: []string{"film-grain"}}: 4, {Models: []string{"custom:old-profile"}}: 1,
	} {
		if items, err := db.Listing.Gallery(ctx, account.ID, *filter, nil, 10); err != nil || len(items) != want {
			t.Fatalf("%+v: %d items, %v", *filter, len(items), err)
		}
	}
}
