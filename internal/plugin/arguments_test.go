package plugin

import (
	"encoding/json"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
)

type (
	named struct {
		Name  string `json:"name"`
		Brief string
	}
	Folder struct{ Sheet }
	Sheet  struct{ Brief, Kept string }
	List   []string
	list   []string
	Looped struct{ *Looped }
	Shared struct{ Deep }
	Deep   struct{ Under string }
	Left   struct{ Shared }
	Right  struct{ Shared }
	Tagged struct {
		Title string `json:"title"`
	}
	Titled struct {
		T string `json:"title"`
	}
	Plain struct{ Size, Shape int }
	Sized struct {
		N int `json:"Size"`
	}
	Settings struct {
		Plain
		Steps int `json:"steps"`
	}
)

// Each case's names are checked against the decoder too, with every name its fields and types could
// be mistaken for, so the rules are encoding/json's and not this test's.
func TestArgumentsAreNamedAsTheDecoderReadsThem(t *testing.T) {
	for name, c := range map[string]struct {
		target any
		want   string
	}{
		"no embedded struct": {struct {
			B      string `json:"b,omitempty"`
			A      int
			C      Plain  `json:"c"`
			Out    string `json:"-"`
			Dash   string `json:"-,"`
			hidden string
		}{}, "b A c -"},
		"in the place it is declared": {struct {
			First int `json:"first"`
			Settings
			Last int `json:"last"`
		}{}, "first Size Shape steps last"},
		"an unexported type's fields":     {struct{ named }{}, "name Brief"},
		"a pointer":                       {struct{ *Plain }{}, "Size Shape"},
		"a pointer the decoder can't set": {struct{ *named }{}, ""},
		"one of those hides a deeper name": {struct {
			*named
			Folder
		}{}, "Kept"},
		"an embedded struct with a tag": {struct {
			Plain `json:"plain"`
		}{}, "plain"},
		"one with only options": {struct {
			Plain `json:",omitempty"`
		}{}, "Size Shape"},
		"one left out": {struct {
			Plain `json:"-"`
			Tagged
		}{}, "title"},
		"what is not a struct": {struct {
			List
			list
		}{}, "List"},
		"a field given the embed option": {struct {
			Look Plain  `json:",embed"`
			Next *Plain `json:"next,embed"`
		}{}, "Size Shape next"},
		"hidden by an outer field": {struct {
			Tagged
			Plain
			Mine string `json:"title"`
			Size string
		}{}, "Shape title Size"},
		"names that differ only in case": {struct {
			named
			Other string `json:"Name"`
		}{}, "name Brief Name"},
		"a clash": {struct {
			Tagged
			Other Titled `json:",embed"` // As if embedded, which go vet would question.
			Plain
		}{}, "Size Shape"},
		"a clash a tag settles": {struct {
			Plain
			Sized
		}{}, "Shape Size"},
		"a clash that hides a deeper name": {struct {
			Left
			Deep
			Other struct{ Under string } `json:",embed"`
		}{}, ""},
		"a type embedded twice": {struct {
			A Deep `json:",embed"`
			B Deep `json:",embed"`
		}{}, ""},
		"what a type embedded twice embeds": {struct {
			Left
			Right
		}{}, "Under"},
		"a type that embeds itself": {struct {
			Looped
			ID int `json:"id"`
		}{}, "id"},
	} {
		t.Run(name, func(t *testing.T) {
			target := reflect.TypeOf(c.target)
			want := strings.Fields(c.want)
			var got []string
			for _, f := range argumentsOf(target) {
				got = append(got, f.name)
			}
			if !slices.Equal(got, want) {
				t.Errorf("names %q, want %q", got, want)
			}
			for _, name := range mistakable(target, map[reflect.Type]bool{}) {
				decoder := json.NewDecoder(strings.NewReader(`{` + strconv.Quote(name) + `:null}`))
				decoder.DisallowUnknownFields()
				err := decoder.Decode(reflect.New(target).Interface())
				if listed := slices.ContainsFunc(got, func(g string) bool { return strings.EqualFold(g, name) }); listed != (err == nil) {
					t.Errorf("listed %q: %v, but the decoder says %v", name, listed, err)
				}
			}
		})
	}
}

// mistakable are the names a struct's fields, their tags and the structs inside it have.
func mistakable(t reflect.Type, met map[reflect.Type]bool) []string {
	for t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	if t.Kind() != reflect.Struct || met[t] {
		return nil
	}
	met[t] = true
	var names []string
	for f := range t.Fields() {
		tag, _, _ := strings.Cut(f.Tag.Get("json"), ",")
		names = append(append(names, f.Name, tag), mistakable(f.Type, met)...)
	}
	return names
}

func TestUnknownFieldSuggestsAnEmbeddedStructsField(t *testing.T) {
	var args struct {
		Settings
		Action string `json:"action"`
	}
	for given, want := range map[string]string{
		"step":     `unknown field "step"; the tool takes: Size (integer), Shape (integer), steps (integer), action (string). Did you mean "steps"?`,
		"Settings": `unknown field "Settings"; the tool takes: Size (integer), Shape (integer), steps (integer), action (string). Did you mean "steps"?`,
	} {
		if got := unknownField(given, reflect.TypeOf(&args)); got != want {
			t.Errorf("message %q, want %q", got, want)
		}
	}
	if got := unknownField("id", reflect.TypeFor[*struct{ *named }]()); got != `unknown field "id"; this tool takes no arguments` {
		t.Errorf("message %q for a tool with nothing to name", got)
	}
}
