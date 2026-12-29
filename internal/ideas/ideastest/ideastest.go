// Package ideastest answers the calls of the shared prompt compiler (package ideas) in tests.
package ideastest

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
)

var names = regexp.MustCompile(`Name (\d+) ideas`)

// Reply is a reply to a call that asks for ideas, each unlike the others, and whether it does.
func Reply(asked string) (string, bool) {
	match := names.FindStringSubmatch(asked)
	if match == nil {
		return "", false
	}
	n, _ := strconv.Atoi(match[1])
	out := make([]string, n)
	for i := range out {
		out[i] = fmt.Sprintf("a potter%d shapes a bowl%d in a barn%d", i, i, i)
	}
	return Ideas(out...), true
}

// Ideas is a reply that names ideas.
func Ideas(list ...string) string {
	reply, _ := json.Marshal(map[string][]string{"ideas": list})
	return string(reply)
}
