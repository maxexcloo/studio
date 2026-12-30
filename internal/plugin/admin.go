package plugin

import (
	"encoding/json"
	"net/http"

	"github.com/maxexcloo/studio/internal/benchmark"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Admin is Studio's own actions that core tools share with the screens' routes: app settings,
// restart, updates and benchmarks, Administration's monitoring and an account's work, the Status
// button and Stats everyone sees, and the gallery's export. One Studio doesn't serve stays nil:
// settings and restart without a settings service, benchmarks without a runner, updates outside a
// standalone binary. An answer a tool only passes on is any.
type Admin struct {
	Settings     Call[None, []AppSetting]
	SetSetting   Call[SettingChange, []AppSetting]
	Restart      Call[None, any]
	UpdateStatus Call[None, any]
	CheckUpdate  Call[None, any]
	ApplyUpdate  Call[None, any]

	Benchmarks      Call[BenchmarkQuery, any]
	RunBenchmark    Call[benchmark.Request, any]
	StopBenchmark   Call[None, any]
	DeleteBenchmark Call[BenchmarkID, any]

	Health           Call[None, any]
	Usage            Call[UsageQuery, any]
	Performance      Call[PeriodQuery, any]
	Connections      Call[None, any]
	ConnectionHealth Call[None, any]
	AccountWork      Call[AccountID, any]
	DeleteAccount    Call[AccountID, any]
	Status           Call[None, any]
	Stats            Call[StatsQuery, any]

	Export func(http.ResponseWriter, *http.Request, accounts.Account)
}

// AppSetting is a setting with its value and source (env, file, app or default; empty while unset).
// EnvVar is the STUDIO_* environment variable that overrides this setting.
// Writable says studio.yaml on disk can be updated in-app rather than locking file values.
// Restart marks a value that differs from the one Studio runs with until it restarts.
// Effective is what an unset setting runs with, where that isn't a default: a folder studio-agent
// reports, the model another setting names, or what Studio uses in its place.
// Missing is the key an off plugin's switch waits for, which only the environment gives.
// Waiting is why a plugin that is turned on is off until a key is there.
type AppSetting struct {
	config.Setting
	config.Value
	EnvVar    string `json:"envVar"`
	Writable  bool   `json:"writable,omitempty"`
	Restart   bool   `json:"restart"`
	Effective string `json:"effective,omitempty"`
	Missing   string `json:"missing,omitempty"`
	Waiting   string `json:"waiting,omitempty"`
}

// SettingChange sets a setting, or clears it given null.
type SettingChange struct {
	Key   string          `json:"-" path:"key"`
	Value json.RawMessage `json:"value"`
}

type AccountID struct {
	ID int64 `json:"-" path:"id" label:"account"`
}

type BenchmarkID struct {
	ID int64 `json:"-" path:"id" label:"benchmark"`
}

type BenchmarkQuery struct {
	Suite string `json:"-" query:"suite"`
	Model string `json:"-" query:"model"`
}

type PeriodQuery struct {
	Days string `json:"-" query:"days"`
}

type StatsQuery struct {
	TimeZone string `json:"-" query:"timeZone"`
}

type UsageQuery struct {
	PeriodQuery
	Owner string `json:"-" query:"owner"`
}
