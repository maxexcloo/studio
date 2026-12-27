import Foundation

/// What a pasted Civitai link names.
public enum CivitaiLink: Equatable {
  case model(Int, version: Int?)
  case version(Int)
  case media(Int)
  case creator(String)
  case tag(String)

  /// Reads a link to one of Civitai's sites; anything else is a search.
  public init?(_ text: String) {
    guard let url = URLComponents(string: text.trimmingCharacters(in: .whitespacesAndNewlines)), let host = url.host?.lowercased(),
      ["civitai.com", "civitai.green", "civitai.red"].contains(host.hasPrefix("www.") ? String(host.dropFirst(4)) : host)
    else { return nil }
    var parts = url.path.split(separator: "/").map(String.init)
    // A download link names the version whose file it downloads.
    if parts.starts(with: ["api", "download", "models"]) { parts = ["model-versions"] + parts.dropFirst(3) }
    guard parts.count > 1 else { return nil }
    let id = Int(parts[1]).flatMap { $0 > 0 ? $0 : nil }
    switch (parts[0], id) {
    case ("user", _): self = .creator(parts[1])
    case ("tag", _): self = .tag(parts[1])
    case ("images", let id?): self = .media(id)
    case ("model-versions", let id?): self = .version(id)
    case ("models", let id?):
      self = .model(id, version: url.queryItems?.first { $0.name == "modelVersionId" }?.value.flatMap(Int.init))
    default: return nil
    }
  }
}

/// Whether a LoRA made for one base model runs on a model that takes another, across Civitai's names and Radiance's.
public enum CivitaiBase {
  /// The same name, or a variant of it (Flux.2 D for Flux 2, Wan Video 2.1 T2V for Wan 2.1), but not
  /// another version (Qwen 2.1 for Qwen 2) or a relative (Illustrious for SDXL).
  public static func suits(_ base: String, _ taken: String) -> Bool {
    let want = tokens(taken).joined()
    let have = tokens(base)
    guard !want.isEmpty, !have.isEmpty else { return false }
    for count in 1...have.count {
      if count < have.count, have[count].wholeMatch(of: /\d+(?:\.\d+)?/) != nil { continue }
      if have.prefix(count).joined() == want { return true }
    }
    return false
  }

  /// A base model's name as lowercase words, keeping versions such as 2.1 whole.
  static func tokens(_ name: String) -> [String] {
    var words: [Character] = []
    let letters = Array(name)
    func at(_ index: Int) -> Character? { letters.indices.contains(index) ? letters[index] : nil }
    func digit(_ index: Int) -> Bool { at(index)?.isNumber == true }
    func letter(_ index: Int) -> Bool { at(index).map { $0.isASCII && $0.isLetter } == true }
    func upper(_ index: Int) -> Bool { letter(index) && letters[index].isUppercase }
    func lower(_ index: Int) -> Bool { letter(index) && letters[index].isLowercase }
    for (index, character) in letters.enumerated() {
      if character == "_" || character == "-" || character.isWhitespace || (character == "." && !(digit(index - 1) && digit(index + 1))) {
        words.append(" ")
        continue
      }
      // Words run together part where a capital starts one: ZImageTurbo, LTXVideo.
      if upper(index), lower(index - 1) || (upper(index - 1) && lower(index + 1)) { words.append(" ") }
      // A name parts from its version, LTXV2, though not from a size or mode such as A14B or I2V.
      if digit(index), words.count > 1, words.suffix(2).allSatisfy({ $0.isASCII && $0.isLetter }), !letter(index + 1), !(digit(index + 1) && letter(index + 2)) { words.append(" ") }
      words.append(character)
    }
    let parts = String(words).lowercased().split(separator: " ").map(String.init)
    func starts(_ words: String...) -> Bool { parts.starts(with: words) }
    func after(_ count: Int) -> [String] { Array(parts.dropFirst(count)) }
    if starts("stable", "diffusion", "xl") { return ["sdxl"] + after(3) }
    if starts("stable", "diffusion") { return ["sd"] + after(2) }
    if parts == ["qwen"] { return ["qwen", "image"] }
    if starts("sdxl", "1.0") { return ["sdxl"] + after(2) }
    if starts("wan", "video") { return ["wan"] + after(2) }
    if starts("ltxv") { return (parts.count > 1 && parts[1].first!.isNumber ? ["ltx"] : ["ltx", "video"]) + after(1) }
    if starts("mini", "max", "h3") { return after(2) }
    if starts("minimax", "h3") || starts("fast", "h3") { return after(1) }
    if starts("fasth3") { return ["h3"] + after(1) }
    if starts("hi", "dream", "i1") { return ["hi", "dream"] + after(3) }
    if starts("hidream", "i1") { return ["hidream"] + after(2) }
    if starts("flux", "1") || starts("flux", "2"), parts.count > 2 {
      return Array(parts.prefix(2)) + [["d": "dev", "s": "schnell"][parts[2]] ?? parts[2]] + after(3)
    }
    return parts
  }
}
