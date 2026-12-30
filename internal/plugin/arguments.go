package plugin

import (
	"cmp"
	"reflect"
	"slices"
	"strings"
)

// argument is a field a tool's arguments may name.
type argument struct {
	reflect.Type
	name string
	// index leads to the field from the outermost struct, a step for each struct it is embedded in.
	index []int
	// tagged says the name is the JSON tag's own, and sealed that the decoder can't reach the field: it
	// won't make the unexported struct an embedded pointer leaves out.
	tagged, sealed bool
}

// argumentsOf are the names encoding/json reads into a struct, in the order they are declared, an
// embedded struct's in its place. As there, the shallowest field of a name hides the others; of
// several as shallow, the one with a tag does, and if that settles nothing the name is not taken.
func argumentsOf(t reflect.Type) []argument {
	type embedded struct {
		argument
		// again marks a type met before: its own fields may clash, but what it embeds is not read twice.
		again bool
	}
	var found, taken []argument
	met := map[reflect.Type]bool{t: true}
	for queue := []embedded{{argument: argument{Type: t}}}; len(queue) > 0; queue = queue[1:] {
		outer := queue[0]
		for f := range outer.Fields() {
			tag := f.Tag.Get("json")
			name, options, _ := strings.Cut(tag, ",")
			inner, pointer := f.Type, f.Type.Kind() == reflect.Pointer && f.Type.Name() == ""
			if pointer {
				inner = inner.Elem()
			}
			within := f.Anonymous && inner.Kind() == reflect.Struct
			if tag == "-" || !f.IsExported() && !within {
				continue
			}
			field := argument{f.Type, cmp.Or(name, f.Name), slices.Concat(outer.index, f.Index), name != "", outer.sealed || pointer && !f.IsExported()}
			within = within || inner.Kind() == reflect.Struct && slices.Contains(strings.Split(options, ","), "embed")
			if !within || field.tagged {
				found = append(found, field)
				continue
			}
			if !outer.again {
				field.Type = inner
				queue = append(queue, embedded{field, met[inner]})
			}
			met[inner] = true
		}
	}
	rank := func(a, b argument) int {
		if a.tagged != b.tagged && len(a.index) == len(b.index) {
			if a.tagged {
				return -1
			}
			return 1
		}
		return cmp.Compare(len(a.index), len(b.index))
	}
	slices.SortFunc(found, func(a, b argument) int { return cmp.Or(strings.Compare(a.name, b.name), rank(a, b)) })
	for len(found) > 0 {
		same := 1
		for same < len(found) && found[same].name == found[0].name {
			same++
		}
		if !found[0].sealed && (same == 1 || rank(found[0], found[1]) != 0) {
			taken = append(taken, found[0])
		}
		found = found[same:]
	}
	slices.SortFunc(taken, func(a, b argument) int { return slices.Compare(a.index, b.index) })
	return taken
}
