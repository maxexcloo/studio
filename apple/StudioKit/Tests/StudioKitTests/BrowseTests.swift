import Foundation
import Testing

@testable import StudioKit

struct BrowseTests {
  @Test(arguments: [
    ("Krea 2 Turbo", "Krea 2"), ("ZImageTurbo", "Z-Image"), ("Z-Image Turbo", "ZImageTurbo"), ("SDXL 1.0", "SDXL"),
    ("SDXL Lightning", "SDXL 1.0"), ("Flux.1 D", "Flux 1"), ("Flux.1 S", "Flux.1 Schnell"), ("Flux.2 Klein 9B-base", "Flux 2 Klein 9B"),
    ("Qwen", "Qwen-Image"), ("Qwen-Image", "Qwen"), ("Wan Video 2.2 T2V-A14B", "Wan 2.2"), ("LTXV2", "LTX-2"), ("LTX-Video", "LTXV"),
    ("FastH3", "MiniMax H3"), ("HiDream", "HiDream-I1"), ("SD 3.5", "SD3.5"), ("Chroma", "Chroma"),
  ]) func baseModelsSuitTheirOwnAndVariants(base: String, taken: String) { #expect(CivitaiBase.suits(base, taken)) }

  @Test(arguments: [
    ("Qwen 2.1", "Qwen 2"), ("Krea 2", "Krea 2 Turbo"), ("Illustrious", "SDXL"), ("Flux.1 S", "Flux.1 D"), ("Flux.1 D", "Flux"),
    ("Wan Video 2.2 T2V", "Wan 2.1"), ("LTXV 2", "LTX-Video"), ("", "SDXL"),
  ]) func otherVersionsAndRelativesDoNot(base: String, taken: String) { #expect(!CivitaiBase.suits(base, taken)) }

  @Test func readsCivitaiLinks() {
    #expect(CivitaiLink("https://civitai.com/models/12/a-name?modelVersionId=34") == .model(12, version: 34))
    #expect(CivitaiLink("https://civitai.com/api/download/models/34?type=Model") == .version(34))
    #expect(CivitaiLink(" https://www.civitai.com/images/56 ") == .media(56))
    #expect(CivitaiLink("https://civitai.red/tag/red%20fox") == .tag("red fox"))
    #expect(CivitaiLink("https://image.civitai.com/key/uuid/original=true/uuid.png") == nil)
    #expect(CivitaiLink("red fox") == nil)
  }

  @Test func readsRedditLinks() {
    #expect(RedditLink("https://old.reddit.com/r/Birds/comments/AbC1/a_heron/") == .post(id: "abc1", subreddit: "Birds"))
    #expect(RedditLink("https://redd.it/abc1") == .post(id: "abc1", subreddit: nil))
    #expect(RedditLink("https://reddit.com/user/robin/comments/abc1") == .post(id: "abc1", subreddit: "u_robin"))
    #expect(RedditLink("https://www.reddit.com/r/birds/s/Heron1x") == .share(subreddit: "birds", code: "Heron1x"))
    #expect(RedditLink("r/birds+herons") == .place("/r/birds+herons", sort: nil, period: nil, search: ""))
    #expect(RedditLink("https://redlib.example/r/birds/top?t=week", redlib: "https://redlib.example") == .place("/r/birds", sort: .top, period: .week, search: ""))
    #expect(RedditLink("https://redlib.example/r/birds") == nil)
    #expect(RedditLink("a heron") == nil)
  }

  @Test func listsRedditByPath() {
    var listing = RedditListing(place: "/r/birds")
    listing.sort = .top
    #expect(listing.path == "/r/birds/top?t=week")
    listing.search = "a heron & chicks"
    #expect(listing.path == "/r/birds/search?q=a%20heron%20%26%20chicks&restrict_sr=on&sort=relevance&t=all")
    listing.place = "/user/robin/submitted"
    #expect(listing.path == "/search?q=author:robin%20a%20heron%20%26%20chicks&sort=relevance&t=all")
    listing.search = ""
    listing.sort = .rising
    #expect(listing.path == "/user/robin/submitted?sort=hot")
    #expect(RedditListing().path == "/hot")
  }

  @Test func sharesFeedsAsText() {
    let feeds = [RedditFeedInput(id: "birds", name: "Birds", subreddits: ["herons"])]
    let (next, read) = RedditFeeds.adding("birds: egrets+herons\nRobin: u/robin\nhttps://reddit.com/r/owls+hawks+kites\n\nno!", to: feeds)
    #expect(read == 3)
    #expect(RedditFeeds.text(next) == "Birds: herons+egrets\nRobin: u/robin\nowls & hawks: owls+hawks+kites")
    #expect(next.map(\.id) == ["birds", "robin", "owls-hawks"])
  }

  /// Strangers write posts and comments, so their links may only open pages.
  @Test func linksOnlyToPages() {
    let links = { (text: AttributedString) in text.runs.compactMap { $0.link?.absoluteString } }
    let html = PlainHTML.attributed(
      #"<a href="https://a.com/">a</a> <a href="/r/pics">b</a> <a href="tel:1">c</a> <a href="FILE:///etc">d</a> <a href="studio://chat">e</a> <a href="javascript:x">f</a>"#)
    #expect(links(html) == ["https://a.com/", "https://www.reddit.com/r/pics"])
    #expect(String(html.characters) == "a b c d e f")
    let markdown = PlainHTML.markdown("[a](http://a.com) [b](sms:1) <shortcuts://run>")
    #expect(links(markdown) == ["http://a.com"])
  }
}
