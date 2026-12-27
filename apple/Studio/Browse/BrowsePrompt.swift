import Foundation
import StudioKit

/// What a site's prompts carry that Studio's don't.
nonisolated enum BrowsePrompt {
  /// A prompt without Automatic1111's inline LoRA tags, `<lora:name:0.8>`, and the commas they leave.
  static func stripped(_ prompt: String) -> String {
    prompt.replacing(/(?i)<(?:lora|lyco):[^<>]+>/, with: " ")
      .replacing(/\s*,\s*(?:,\s*)+/, with: ", ")
      .replacing(/[ \t]{2,}/, with: " ")
      .trimmingCharacters(in: .whitespacesAndNewlines.union(CharacterSet(charactersIn: ",")))
  }

  private static func plain(_ name: String) -> String {
    let name = name.trimmingCharacters(in: .whitespaces).lowercased()
    return name.hasSuffix(".safetensors") ? String(name.dropLast(12)) : name
  }

  /// The installed LoRA a file's name, a title or an alias means.
  static func lora(_ name: String?, among loras: [LibraryEntry]) -> LibraryEntry? {
    let want = plain(name ?? "")
    guard !want.isEmpty else { return nil }
    return loras.first { lora in
      lora.installed == true
        && ([lora.id, lora.name] + (lora.data.fields["aliases"]?.list.compactMap(\.text) ?? [])).contains { plain($0) == want }
    }
  }
}
