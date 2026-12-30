package fleet

import (
	"context"
	"fmt"
	"net/http"
	"path"
	"slices"
	"strconv"
	"strings"

	"go.yaml.in/yaml/v4"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Headroom is how much more than its file a model holds on its cards once loaded, when its header
// does not reveal tensor weights or KV cache geometry.
const (
	Headroom          = 1.2
	defaultKVContext  = 16384
	ggufWeightMargin  = 1.05
	safetensorsMargin = 1.15
	runtimeOverhead   = 512 << 20
)

// suggestedEntry is a fleet entry worked out for a model file, the lines of YAML it is in the fleet
// file, and why it is so.
type suggestedEntry struct {
	Entry agent.FleetModel `json:"entry"`
	Text  string           `json:"text"`
	Why   []string         `json:"why"`
}

// CardMemory is what one of the fleet's cards holds in all, on average: Radiance's reported
// vram_bytes where present, else what is free on each plus what its resident models hold. Zero
// where Radiance reports no cards.
func CardMemory(live radiance.Fleet) int64 {
	if len(live.Cards) == 0 {
		return 0
	}
	var reported int64
	reportedCards := 0
	for _, c := range live.Cards {
		if c.TotalBytes > 0 {
			reported += c.TotalBytes
			reportedCards++
		}
	}
	if reportedCards == len(live.Cards) {
		return reported / int64(reportedCards)
	}
	var total int64
	for _, c := range live.Cards {
		total += c.FreeBytes
	}
	for _, m := range live.Models {
		if !m.Adapter && m.State == "resident" {
			total += m.Charge * int64(max(m.TP, 1))
		}
	}
	return total / int64(len(live.Cards))
}

// estimateMemory works out how much VRAM a model needs loaded from its header where readable,
// falling back to the flat headroom multiplier on its file size.
func estimateMemory(fileSize int64, info *agent.ModelSizing) (need int64, basis string) {
	if info != nil && info.WeightBytes > 0 {
		if info.KVBytesPerToken > 0 {
			ctx := defaultKVContext
			if info.ContextLength > 0 && info.ContextLength < ctx {
				ctx = info.ContextLength
			}
			kv := info.KVBytesPerToken * int64(ctx)
			need = int64(float64(info.WeightBytes)*ggufWeightMargin) + kv + runtimeOverhead
			label := "GGUF"
			if info.Architecture != "" {
				label = info.Architecture + " GGUF"
			}
			return need, fmt.Sprintf("Its %s holds %s of weights and about %s of KV cache at %s context (%s loaded)",
				label, gigabytes(info.WeightBytes), gigabytes(kv), contextLabel(ctx), gigabytes(need))
		}
		need = max(int64(float64(info.WeightBytes)*safetensorsMargin), info.WeightBytes+runtimeOverhead)
		label := info.Format
		if info.Architecture != "" {
			label = info.Architecture
		}
		return need, fmt.Sprintf("Its %s weights are %s, so it needs about %s loaded",
			label, gigabytes(info.WeightBytes), gigabytes(need))
	}
	need = int64(float64(fileSize) * Headroom)
	return need, fmt.Sprintf("Its file is %s, so it needs about %s loaded", gigabytes(fileSize), gigabytes(need))
}

func contextLabel(tokens int) string {
	if tokens >= 1024 && tokens%1024 == 0 {
		return fmt.Sprintf("%dk", tokens/1024)
	}
	return strconv.Itoa(tokens)
}

// commonest is the value most of values share, the first of them on a tie; "" for none.
func commonest(values []string) string {
	counts := map[string]int{}
	best := ""
	for _, v := range values {
		if v == "" {
			continue
		}
		if counts[v]++; counts[v] > counts[best] {
			best = v
		}
	}
	return best
}

// ModelID derives a valid Radiance fleet model ID (^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$)
// from a model file's name, keeping already-valid stems unchanged.
func ModelID(name string) string {
	stem := strings.TrimSuffix(path.Base(name), path.Ext(name))
	var b strings.Builder
	dash := false
	for _, r := range stem {
		switch {
		case r >= 'A' && r <= 'Z' || r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '.' || r == '_' || r == '-':
			b.WriteRune(r)
			dash = false
		default:
			if !dash && b.Len() > 0 {
				b.WriteByte('-')
				dash = true
			}
		}
	}
	id := strings.Trim(b.String(), "._-")
	if len(id) > 128 {
		id = strings.TrimRight(id[:128], "._-")
	}
	if id == "" {
		return "model"
	}
	return id
}

// suggestFleetEntry works out a fleet entry for a model file: named by its stem, on as many cards
// as its estimated memory needs, with the LoRA folder and slots most of the fleet's entries share.
func suggestFleetEntry(file agent.File, info *agent.ModelSizing, entries agent.Fleet, live radiance.Fleet) suggestedEntry {
	entry := agent.FleetModel{Name: ModelID(file.Name), Model: file.Path, TP: 1}
	var why []string
	if card := CardMemory(live); card > 0 && (file.Size > 0 || (info != nil && info.WeightBytes > 0)) {
		need, basis := estimateMemory(file.Size, info)
		needed := max(int((need+card-1)/card), 1)
		entry.TP = min(needed, len(live.Cards))
		if needed > len(live.Cards) {
			why = append(why, fmt.Sprintf("%s; each card holds about %s, so it needs %s (more than the %s Radiance has).",
				basis, gigabytes(card), Plural(needed, "card"), Plural(len(live.Cards), "card")))
		} else {
			why = append(why, fmt.Sprintf("%s; each card holds about %s, so it takes %s.",
				basis, gigabytes(card), Plural(entry.TP, "card")))
		}
	} else {
		why = append(why, "Radiance didn't report its cards, so it starts on one.")
	}
	var dirs, slots []string
	for _, m := range entries.Models {
		if m.LoRADir != nil {
			dirs = append(dirs, *m.LoRADir)
		}
		if m.MaxLoRAs != nil {
			slots = append(slots, fmt.Sprint(*m.MaxLoRAs))
		}
	}
	if dir := commonest(dirs); dir != "" {
		entry.LoRADir = &dir
		why = append(why, "Its LoRA folder is the one most of Radiance's models share.")
	}
	if count, err := strconv.Atoi(commonest(slots)); err == nil {
		entry.MaxLoRAs = &count
	}
	return suggestedEntry{Entry: entry, Text: entryYAML(entry), Why: why}
}

// entryYAML is a fleet entry as the fleet file's models map holds it.
func entryYAML(m agent.FleetModel) string {
	fields := map[string]any{"model": m.Model, "tp": m.TP}
	if m.LoRADir != nil {
		fields["lora-dir"] = *m.LoRADir
	}
	if m.MaxLoRAs != nil {
		fields["max-loras"] = *m.MaxLoRAs
	}
	out, _ := yaml.Marshal(map[string]map[string]any{m.Name: fields})
	return string(out)
}

func gigabytes(n int64) string { return fmt.Sprintf("%.1f GB", float64(n)/1e9) }

// Plural counts a noun.
func Plural(n int, noun string) string {
	if n == 1 {
		return "1 " + noun
	}
	return fmt.Sprintf("%d %ss", n, noun)
}

// FilePath is the path of the file to work out an entry for.
type FilePath struct {
	Path string `json:"-" query:"path"`
}

// Suggest answers the fleet entry Studio would give a model file in Radiance's models folder,
// for Add to Radiance… to start from and an administrator to copy.
func (s *Service) Suggest(ctx context.Context, a accounts.Account, in FilePath) (suggestedEntry, error) {
	if err := s.MayManageFiles(a); err != nil {
		return suggestedEntry{}, err
	}
	listing, err := s.Agent.List(ctx)
	if err != nil {
		return suggestedEntry{}, plugin.DownloadError(err)
	}
	i := slices.IndexFunc(listing.Files, func(f agent.File) bool { return f.Directory == records.ModelKind && f.Path == in.Path })
	if i < 0 {
		return suggestedEntry{}, plugin.Refuse(http.StatusNotFound, "Choose a file in the models folder")
	}
	entries, err := s.Agent.Fleet(ctx)
	if err != nil {
		return suggestedEntry{}, plugin.DownloadError(err)
	}
	return s.suggestEntry(ctx, listing.Files[i], entries), nil
}

// suggestEntry works out a model file's fleet entry from what its header and Radiance's cards say,
// where each can be read.
func (s *Service) suggestEntry(ctx context.Context, file agent.File, entries agent.Fleet) suggestedEntry {
	live, _ := s.Radiance.FleetLoad(ctx)
	var info *agent.ModelSizing
	if sizing, err := s.Agent.Sizing(ctx, records.ModelKind, file.ModelDir, file.Name); err == nil && sizing.WeightBytes > 0 {
		info = &sizing
	}
	return suggestFleetEntry(file, info, entries, live)
}
