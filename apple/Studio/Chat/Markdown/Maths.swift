import Foundation

/// TeX as plain characters: x², ½(a + b), ∑ᵢ xᵢ. What no character shows, such as a matrix, stays as TeX.
nonisolated enum Maths {
  static func plain(_ tex: String) -> String {
    var reader = Reader(rest: tex[...])
    guard let text = reader.read(until: nil) else { return tex }
    return text.replacing(/[ \t]+/, with: " ").trimmingCharacters(in: .whitespacesAndNewlines)
  }

  private struct Reader {
    var rest: Substring

    /// Everything up to `end`, or nothing where a part of it can't be shown.
    mutating func read(until end: Character?) -> String? {
      var text = ""
      while let next = rest.popFirst() {
        if next == end { return text }
        switch next {
        case "\\":
          guard let part = command(after: &text) else { return nil }
          text += part
        case "^", "_":
          guard let part = argument() else { return nil }
          text += Self.raised(part, next == "^" ? Maths.above : Maths.below, sign: next)
        case "{":
          guard let part = read(until: "}") else { return nil }
          text += part
        case "}": return nil
        case "~": text += " "
        case "&": text += " "
        case "-": text += "−"
        case "'": text += "′"
        case "=", "+", "<", ">": text += " \(next) "
        default: text.append(next)
        }
      }
      return end == nil ? text : nil
    }

    /// What a command or a script takes: a group, a command or one character.
    private mutating func argument() -> String? {
      rest = rest.drop(while: \.isWhitespace)
      guard let next = rest.popFirst() else { return nil }
      switch next {
      case "{": return read(until: "}")
      case "\\":
        var none = ""
        return command(after: &none)
      default: return next == "-" ? "−" : String(next)
      }
    }

    private mutating func command(after text: inout String) -> String? {
      guard let first = rest.first else { return nil }
      guard first.isASCII, first.isLetter else {
        rest.removeFirst()
        switch first {
        case "\\": return "\n"
        case ",", ";", ":", " ": return " "
        case "!": return ""
        case "{", "}", "%", "$", "#", "&", "_", "|": return String(first)
        default: return nil
        }
      }
      let name = String(rest.prefix { $0.isASCII && $0.isLetter })
      rest = rest.dropFirst(name.count)
      switch name {
      case "frac", "dfrac", "tfrac", "cfrac":
        guard let over = argument(), let under = argument() else { return nil }
        let (above, below) = (Self.held(over), Self.held(under))
        return above + (above.last == ")" || below.first == "(" ? " / " : "⁄") + below
      case "sqrt":
        var root = "√"
        if rest.first == "[" {
          rest.removeFirst()
          guard let index = read(until: "]") else { return nil }
          root = Self.raised(index, Maths.above, sign: "^") + root
        }
        return argument().map { root + Self.held($0) }
      case "text", "mathrm", "mathbf", "mathit", "mathsf", "operatorname", "textbf", "textit", "boxed", "mathcal", "boldsymbol":
        return argument()
      case "mathbb": return argument().map { Maths.boards[$0] ?? $0 }
      case "hat", "bar", "vec", "dot", "ddot", "tilde", "overline":
        guard let part = argument(), part.count == 1, let mark = Maths.marks[name] else { return nil }
        return part + mark
      case "left", "right", "big", "Big", "bigg", "Bigg", "bigl", "bigr", "Bigl", "Bigr":
        if rest.first == "." { rest.removeFirst() }
        return ""
      case "displaystyle", "limits", "nolimits": return ""
      case "quad", "qquad": return "  "
      default:
        if let symbol = Maths.symbols[name] { return symbol }
        guard Maths.functions.contains(name) else { return nil }
        // Its argument follows it closely, so a gap keeps the two apart.
        rest = rest.drop(while: \.isWhitespace)
        return text.last?.isLetter == true ? " \(name)" + gap : name + gap
      }
    }

    private var gap: String { rest.first.map { "^_({[".contains($0) } == true ? "" : " " }

    /// Brackets around what is more than one term.
    private static func held(_ text: String) -> String {
      let words = text.trimmingCharacters(in: .whitespaces)
      return words.allSatisfy { $0.isLetter || $0.isNumber || $0 == "." } ? words : "(\(words))"
    }

    private static func raised(_ text: String, _ marks: [Character: Character], sign: Character) -> String {
      let words = text.trimmingCharacters(in: .whitespaces)
      let small = words.filter { $0 != " " }.compactMap { marks[$0] }
      if small.count == words.count(where: { $0 != " " }) { return String(small) }
      return words.count == 1 ? "\(sign)\(words)" : "\(sign)(\(words))"
    }
  }

  private static func pairs(_ from: String, _ to: String) -> [Character: Character] { Dictionary(uniqueKeysWithValues: zip(from, to)) }

  private static let above = pairs(
    "0123456789+−=()abcdefghijklmnoprstuvwxyzTβγδθφχ′∗", "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ᵃᵇᶜᵈᵉᶠᵍʰⁱʲᵏˡᵐⁿᵒᵖʳˢᵗᵘᵛʷˣʸᶻᵀᵝᵞᵟᶿᵠᵡ′*")
  private static let below = pairs("0123456789+−=()aehijklmnoprstuvxβγρφχ", "₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎ₐₑₕᵢⱼₖₗₘₙₒₚᵣₛₜᵤᵥₓᵦᵧᵨᵩᵪ")
  private static let marks = ["hat": "\u{302}", "bar": "\u{304}", "overline": "\u{304}", "vec": "\u{20D7}", "dot": "\u{307}", "ddot": "\u{308}", "tilde": "\u{303}"]
  private static let boards = ["R": "ℝ", "N": "ℕ", "Z": "ℤ", "Q": "ℚ", "C": "ℂ", "P": "ℙ", "E": "𝔼"]
  private static let functions: Set = [
    "sin", "cos", "tan", "cot", "sec", "csc", "arcsin", "arccos", "arctan", "sinh", "cosh", "tanh", "log", "ln", "exp", "lim", "max",
    "min", "sup", "inf", "det", "gcd", "arg", "dim", "ker", "deg",
  ]
  private static let symbols = [
    "alpha": "α", "beta": "β", "gamma": "γ", "delta": "δ", "epsilon": "ϵ", "varepsilon": "ε", "zeta": "ζ", "eta": "η", "theta": "θ",
    "vartheta": "ϑ", "iota": "ι", "kappa": "κ", "lambda": "λ", "mu": "μ", "nu": "ν", "xi": "ξ", "pi": "π", "rho": "ρ", "sigma": "σ",
    "tau": "τ", "upsilon": "υ", "phi": "φ", "varphi": "φ", "chi": "χ", "psi": "ψ", "omega": "ω", "Gamma": "Γ", "Delta": "Δ",
    "Theta": "Θ", "Lambda": "Λ", "Xi": "Ξ", "Pi": "Π", "Sigma": "Σ", "Phi": "Φ", "Psi": "Ψ", "Omega": "Ω", "infty": "∞",
    "partial": "∂", "nabla": "∇", "sum": "∑", "prod": "∏", "int": "∫", "iint": "∬", "oint": "∮", "cdot": " · ", "times": " × ",
    "div": " ÷ ", "pm": " ± ", "mp": " ∓ ", "ast": "∗", "circ": "°", "leq": " ≤ ", "le": " ≤ ", "geq": " ≥ ", "ge": " ≥ ",
    "neq": " ≠ ", "ne": " ≠ ", "approx": " ≈ ", "equiv": " ≡ ", "sim": " ∼ ", "propto": " ∝ ", "ll": " ≪ ", "gg": " ≫ ",
    "to": " → ", "rightarrow": " → ", "leftarrow": " ← ", "Rightarrow": " ⇒ ", "implies": " ⇒ ", "iff": " ⇔ ",
    "Leftrightarrow": " ⇔ ", "mapsto": " ↦ ", "in": " ∈ ", "notin": " ∉ ", "subset": " ⊂ ", "subseteq": " ⊆ ", "cup": " ∪ ",
    "cap": " ∩ ", "emptyset": "∅", "forall": "∀", "exists": "∃", "neg": "¬", "land": " ∧ ", "lor": " ∨ ", "mid": " | ",
    "ldots": "…", "cdots": "⋯", "dots": "…", "prime": "′", "hbar": "ℏ", "ell": "ℓ", "langle": "⟨", "rangle": "⟩", "lfloor": "⌊",
    "rfloor": "⌋", "lceil": "⌈", "rceil": "⌉", "vert": "|", "Vert": "‖", "perp": " ⊥ ", "parallel": " ∥ ", "angle": "∠",
  ]
}
