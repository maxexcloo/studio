import Foundation
import Testing

@testable import StudioKit

/// The web's own cases (`features/viewer/lineage-change.test.ts`).
struct LineageTests {
  private func item(_ over: String = "{}") throws -> StoreMedia {
    let plain = """
      {"id":2,"kind":"image","caption":"","createdAt":0,"duration":0,"height":1,"width":1,"mime":"image/png","notes":"","origin":"composer",
      "review":"","tags":[],"title":"","verdict":"","loraNames":{"grain":"Film Grain","glow":"Soft Glow"},"model":"base","modelName":"Base",
      "prompt":"a harbour at dusk","settings":{"loras":[],"references":[]}}
      """
    var made = try JSONSerialization.jsonObject(with: Data(plain.utf8)) as! [String: Any]
    for (key, value) in try JSONSerialization.jsonObject(with: Data(over.utf8)) as! [String: Any] {
      made[key] = key == "settings" ? (made[key] as! [String: Any]).merging(value as! [String: Any]) { $1 } : value
    }
    return try JSONDecoder().decode(StoreMedia.self, from: JSONSerialization.data(withJSONObject: made))
  }

  @Test func namesLoRAAndReferenceChanges() throws {
    let parent = try item(
      #"{"id":1,"settings":{"loras":[{"name":"grain","strength":0.6,"triggers":[]},{"name":"glow","strength":1,"triggers":[]}]}}"#)
    let edited = try item(
      #"{"action":"edit","prompt":"a harbour at dusk, sunset glow","settings":{"loras":[{"name":"grain","strength":0.8,"triggers":[]}],"references":[{"id":1,"role":"reference"},{"id":9,"role":"reference"}]}}"#)
    #expect(edited.change(from: parent) == "Edited: sunset glow · Film Grain 0.6 → 0.8 · Removed Soft Glow · References changed")
    let seeded = try item(
      #"{"settings":{"seed":5,"loras":[{"name":"grain","strength":0.6,"triggers":[]},{"name":"glow","strength":1,"triggers":[]}],"references":[{"id":1,"role":"reference"}]}}"#)
    #expect(seeded.change(from: parent) == "New seed")
    #expect(try item(#"{"action":"upscale","model":"up","modelName":"Upscaler"}"#).change(from: parent) == "Upscaled on Upscaler")
    #expect(try item(#"{"action":"upscale","model":"up","modelName":"up"}"#).change(from: parent) == "Upscaled")
  }

  @Test func namesARewordedPromptWithoutItsScatteredWords() throws {
    let long = "a quiet harbour at dusk with boats moored along the old stone pier under soft warm light and gulls"
    let parent = try item(#"{"id":1,"prompt":"\#(long)"}"#)
    let now = "a busy harbour at dawn with ferries moored along the new timber pier under hard cold light and gulls"
    #expect(try item(#"{"action":"extend","prompt":"\#(now)"}"#).change(from: parent) == "Extended")
    #expect(try item(#"{"prompt":"\#(long.replacing("dusk", with: "dawn"))"}"#).change(from: parent) == "Reworded: dawn")
  }
}
