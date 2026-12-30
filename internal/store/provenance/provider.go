package provenance

// Provider is where a kind of media is made: on Radiance or in the cloud.
type Provider string

const (
	ProviderCloud    Provider = "cloud"
	ProviderRadiance Provider = "radiance"
)

// Choices lists every Provider.
func (Provider) Choices() []Provider {
	return []Provider{ProviderCloud, ProviderRadiance}
}
