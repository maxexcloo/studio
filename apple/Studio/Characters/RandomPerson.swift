import Foundation

/// The traits Randomise draws a new character's description from, varied so faces don't settle on a
/// model's favourites. They are read by text and image models, so American English.
nonisolated enum RandomPerson {
  private static let age = [
    "mid-twenties",
    "early thirties",
    "late thirties",
    "mid-forties",
    "early fifties",
    "early sixties",
    "seventies",
  ]
  private static let origin = [
    "Andean",
    "Ethiopian",
    "Filipino",
    "Greek",
    "Indigenous Australian",
    "Irish",
    "Japanese",
    "Korean",
    "Lebanese",
    "Mexican",
    "Mongolian",
    "Nigerian",
    "Norwegian",
    "Persian",
    "Polish",
    "Punjabi",
    "Samoan",
    "Tamil",
  ]
  private static let build = [
    "a slight",
    "a lean, wiry",
    "a tall, rangy",
    "a compact, muscular",
    "a broad-shouldered",
    "a soft, rounded",
    "a heavyset",
    "a long-limbed",
  ]
  private static let face = [
    "a long, narrow face with a high forehead",
    "a round face with full cheeks",
    "a square jaw and a broad nose",
    "a heart-shaped face with a pointed chin",
    "high, sharp cheekbones and a thin mouth",
    "an oval face with a strong aquiline nose",
    "a wide face with a flat nose bridge and full lips",
    "an angular face with hollow cheeks",
    "a soft jaw and a small upturned nose",
    "a diamond-shaped face with a cleft chin",
  ]
  private static let eyes = [
    "deep-set dark brown",
    "wide-set hazel",
    "hooded gray",
    "narrow black",
    "large amber",
    "downturned green",
    "heavy-lidded brown",
    "pale blue",
    "close-set gray-green",
  ]
  private static let hair = [
    "a cropped black buzz cut",
    "shoulder-length auburn waves",
    "tight dark coils worn natural",
    "a blunt chin-length black bob",
    "long salt-and-pepper hair in a loose braid",
    "short tousled sandy hair",
    "waist-length straight dark brown hair",
    "a shaved head",
    "thick copper curls",
    "slicked-back silver hair",
    "shaggy chestnut hair with a fringe",
    "neat black cornrows",
    "an undercut dyed faded teal",
    "wispy ash-blond hair tied back",
  ]
  private static let clothes = [
    "a waxed canvas work jacket over a striped shirt",
    "a tailored charcoal suit with an open collar",
    "a hand-knit mustard cardigan and corduroys",
    "a faded band T-shirt and ripped black jeans",
    "a crisp white linen shirt and wide trousers",
    "a bright windbreaker and running tights",
    "a burgundy velvet blazer over a turtleneck",
    "paint-flecked denim overalls",
    "a long olive trench coat and boots",
    "a boldly patterned silk shirt and pleated trousers",
    "a black leather jacket and a plain gray tee",
    "a cream fisherman's sweater and dark jeans",
  ]
  private static let detail = [
    "freckles across the nose and cheeks",
    "round wire-rimmed glasses",
    "a thin scar through one eyebrow",
    "a gap between the front teeth",
    "a small mole above the lip",
    "a slightly crooked, once-broken nose",
    "a silver nose ring",
    "deep laugh lines",
    "a botanical tattoo on one forearm",
    "one gray streak at the temple",
    "thick, straight eyebrows",
    "a patch of vitiligo on one cheek",
  ]

  /// A description of a new person, sharing no trait but their sex with the one it replaces.
  static func describe(replacing last: String) -> String {
    func draw(_ traits: [String]) -> String { traits.filter { !last.contains($0) }.randomElement() ?? traits[0] }
    let person = ["woman", "man"].randomElement()!
    return "\(draw(build)) \(draw(origin)) \(person) in their \(draw(age)) with \(draw(face)), \(draw(eyes)) eyes, "
      + "\(draw(hair)) and \(draw(detail)), wearing \(draw(clothes))"
  }
}
