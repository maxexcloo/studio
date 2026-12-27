import Foundation
import Testing

@testable import StudioKit

struct ContractTests {
  @Test func readsWhatANewerStudioAdds() throws {
    let preferences = try Wire.decode(StoreAccent.self, from: Data(#""ultraviolet""#.utf8))
    #expect(preferences.rawValue == "ultraviolet")
    #expect(try JSONEncoder().encode(preferences) == Data(#""ultraviolet""#.utf8))

    let change = try Wire.decode(ChatDeletedMessages.self, from: Data(#"{"conversationId":"a","ids":[1],"added":{}}"#.utf8))
    #expect(change.ids == [1])
    #expect(try StudioEvent(name: "added.later", data: Data("[]".utf8)) == .unknown("added.later"))
  }

  @Test func readsGoNullsAsEmpty() throws {
    #expect(try Wire.decode(StoreIDs.self, from: Data(#"{"ids":null}"#.utf8)).ids == [])
    #expect(try Wire.decode([StoreJob].self, from: Data("null\n".utf8)) == [])
    #expect(try StudioEvent(name: "queue.moved", data: Data("null".utf8)) == .queueMoved([]))
  }

  @Test func readsWhatAnOlderStudioLacks() throws {
    let job = try Wire.decode(StoreJob.self, from: Data(#"{"id":7,"kind":"image"}"#.utf8))
    #expect(job.id == 7 && job.model == "" && job.progress == 0 && !job.retryable && job.provider.rawValue == "" && job.results.isEmpty)
    #expect(throws: DecodingError.self) { try Wire.decode(StoreMedia.self, from: Data(#"{"id":7}"#.utf8)) }
  }

  @Test func tellsReadyFromPending() throws {
    guard case .pending("writing") = try Wire.decode(Pending<ChatRecreation>.self, from: Data(#"{"status":"writing"}"#.utf8))
    else { throw Mismatch() }
    guard case .ready(let recreation) = try Wire.decode(Pending<ChatRecreation>.self, from: Data(#"{"mediaId":4,"model":"m"}"#.utf8))
    else { throw Mismatch() }
    #expect(recreation.mediaId == 4)
  }

  @Test func escapesAddresses() {
    #expect(API.getRedditFile(path: "a b/c?.jpg").address == "/api/plugins/reddit/file/a%20b/c%3F.jpg")
    #expect(API.getMedia(model: ["a", "b"], q: "1+1 & é").address == "/api/media?model=a&model=b&q=1%2B1%20%26%20%C3%A9")
  }

  struct Mismatch: Error {}
}
