package plugin_test

import (
	"reflect"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/domains/domainstest"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// Only optional plugins and Studio's own server fill in functions on Services. What Studio's own parts
// offer each other is an interface in internal/domains, which a part can't half implement.
func TestServicesHoldFunctionsOnlyForOptionalPlugins(t *testing.T) {
	var bags []string
	for field := range reflect.TypeFor[plugin.Services]().Fields() {
		if field.Type.Kind() != reflect.Pointer || field.Type.Elem().Kind() != reflect.Struct {
			continue
		}
		for slot := range field.Type.Elem().Fields() {
			if slot.IsExported() && slot.Type.Kind() == reflect.Func && field.Type.Elem().PkgPath() == reflect.TypeFor[plugin.Services]().PkgPath() {
				bags = append(bags, field.Name)
				break
			}
		}
	}
	slices.Sort(bags)
	if want := []string{"Admin", "Cloud", "Installs", "Posts", "Servers"}; !slices.Equal(bags, want) {
		t.Errorf("Services has functions to fill in on %v, want only %v", bags, want)
	}
}

// offering is a plugin that keeps Taste, and reading one that keeps the Services it was given.
type offering struct{}

func (offering) Configure(plugin.Services, map[string]any) (plugin.Contribution, error) {
	return plugin.Contribution{Offers: domains.Offers{Taste: domainstest.Taste{Steers: taste.Steering{On: true}}}}, nil
}

func (offering) References() []plugin.Reference {
	return []plugin.Reference{{Kind: "model", Table: "taste_things", Column: "model"}}
}

type reading struct{ given *plugin.Services }

func (r reading) Configure(s plugin.Services, _ map[string]any) (plugin.Contribution, error) {
	*r.given = s
	return plugin.Contribution{}, nil
}

// A plugin given its Services before Taste loads still reaches it, and one whose Taste is off is
// answered as if nothing steers.
func TestAPluginReachesADomainLoadedAfterIt(t *testing.T) {
	for _, on := range []bool{true, false} {
		var given plugin.Services
		db := testsqlite.OpenStore(t)
		if _, err := plugin.Load(t.Context(), map[string]plugin.Plugin{"chat": reading{&given}, "taste": offering{}},
			map[string]config.Plugin{"chat": {Enabled: true}, "taste": {Enabled: on}}, plugin.Services{Store: db}, events.New(),
			func(plugin.Services) map[string]plugin.Tool { return map[string]plugin.Tool{} }); err != nil {
			t.Fatal(err)
		}
		steering, err := given.Taste().Steering(t.Context(), 1, "chats")
		if err != nil || steering.On != on || given.On("taste") != on {
			t.Errorf("with Taste on %t: steering %t, on %t, %v", on, steering.On, given.On("taste"), err)
		}
		// What its tables hold is there while it is off, so where it names models is known either way.
		if len(given.References) != 1 || given.References[0].Table != "taste_things" {
			t.Errorf("with Taste on %t: references %+v", on, given.References)
		}
	}
}
