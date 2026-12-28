import XCTest
@testable import VaultPhotos

final class LibraryTests: XCTestCase {
    func testAddresses() {
        XCTAssertEqual(ServiceLink.normalize("100.71.101.21", defaultPort: 8750)?.absoluteString, "http://100.71.101.21:8750")
        XCTAssertEqual(ServiceLink.normalize(" https://pc.example.ts.net/x?y=1 ", defaultPort: 8750)?.absoluteString, "https://pc.example.ts.net")
        XCTAssertNil(ServiceLink.normalize("file:///etc/passwd", defaultPort: 1))
        XCTAssertNil(ServiceLink.normalize("http://user:pw@host", defaultPort: 1))
        XCTAssertNil(ServiceLink.normalize("", defaultPort: 1))
    }

    func testPathsAreEscaped() throws {
        let url = try ServiceLink("pc", defaultPort: 8750).url("/v1/img", ["path": "F:\\Été & co\\a+b #1.jpg", "w": "320"])
        XCTAssertEqual(url.absoluteString, "http://pc:8750/v1/img?path=F%3A%5C%C3%89t%C3%A9%20%26%20co%5Ca%2Bb%20%231.jpg&w=320")
    }

    func testPhotoPage() throws {
        let page = try JSONDecoder().decode(PhotoPage.self, from: Data(#"{"items":[{"vw_id":"01HZX3V5K6M7N8P9Q0R1S2T3V4","path":"F:\\a\\IMG_1.HEIC","taken":"2024-07-14T18:05:09","width":4032,"height":3024,"live":null,"gps":1},{"path":"F:\\b.jpg","vw_id":null,"taken":null}],"next":"x|y"}"#.utf8))
        XCTAssertEqual(page.items[0].fileName, "IMG_1.HEIC")
        XCTAssertEqual(page.items[0].gps, true)
        let ref = PhotoRef(page.items[0])
        XCTAssertEqual(ref.taken.map(PhotoDate.day), "2024-07-14")
        XCTAssertNil(PhotoRef(page.items[1]).taken)
        XCTAssertTrue(Gateway.isPhotoID(page.items[0].vwId!)); XCTAssertFalse(Gateway.isPhotoID("../../v1/x"))
    }

    func testDetailSurvivesOddColumns() throws {
        let d = try JSONDecoder().decode(PhotoDetail.self, from: Data(#"{"path":"a.jpg","iso":"400","fnumber":1.8,"nsfw":0,"make":12,"people":[{"gallery":"D:\\x","crop_id":3,"identity_id":9,"bbox":[1,2,3,4],"name":"A"}]}"#.utf8))
        XCTAssertEqual(d.iso, 400); XCTAssertEqual(d.nsfw, 0); XCTAssertNil(d.make); XCTAssertEqual(d.people.count, 1)
    }

    func testSafeModeBlocksAdultGalleries() async throws {
        let gateway = try Gateway(address: "127.0.0.1:1", safeOnly: true)
        do { _ = try await gateway.people(.amd); XCTFail("should be refused") } catch let error as ServiceError { XCTAssertEqual(error.kind, .refused) }
        let kept = await gateway.onlySafe([RemotePhoto(path: "a.jpg")])
        XCTAssertEqual(kept, [], "a photo that can't be checked stays hidden")
    }

    func testPeriods() {
        XCTAssertEqual(PhotoDate.range(of: "2024-02")?.to, "2024-02-29")
        XCTAssertEqual(PhotoDate.range(of: "2023")?.from, "2023-01-01")
        XCTAssertNil(PhotoDate.range(of: ""))
    }

    func testPersonalLibrary() throws {
        var lib = PersonalLibrary()
        let a = PhotoRef(source: .pc, key: "F:\\A.jpg"), same = PhotoRef(source: .pc, key: "f:\\a.JPG"), phone = PhotoRef(source: .phone, key: "f:\\a.JPG")
        lib.setFavorite([a], true); lib.setFavorite([same], true)
        XCTAssertEqual(lib.favorites.count, 1); XCTAssertFalse(lib.isFavorite(phone))
        XCTAssertTrue(lib.addAlbum("Trip")); XCTAssertFalse(lib.addAlbum(" trip "))
        let settings = #"{"favorites":["F:\\b.jpg","F:\\clip.mp4"],"hiddenPhotos":["F:\\c.png"],"virtualFolders":{"folders":[{"id":"v1","name":"TRIP","type":"album"},{"id":"v2","name":"Songs","type":"playlist"}],"items":{"v1":["F:\\d.jpg"],"v2":["x.mp3"]}}}"#
        XCTAssertEqual(try lib.importDesktop(Data(settings.utf8)), 3)
        XCTAssertEqual(lib.albums.count, 1); XCTAssertEqual(lib.albums[0].photos.count, 1)
        XCTAssertThrowsError(try lib.importDesktop(Data("[]".utf8)))
        XCTAssertEqual(try JSONDecoder().decode(PersonalLibrary.self, from: JSONEncoder().encode(lib)), lib)
    }

    func testVisionAnswer() throws {
        let answer = try JSONDecoder().decode(VisionClient.Answer.self, from: Data(#"{"image_base64":"iVBORw0KGgo=","session_id":"s","mask_path":"D:\\m.png"}"#.utf8))
        XCTAssertEqual(try answer.image().count, 8)
        XCTAssertThrowsError(try answer.mask())
    }
}

final class MapTests: XCTestCase {
    func testOutlines() {
        XCTAssertEqual(WorldMap.points("M10 20l1 0 2-3 0 5zm5 5l1 1"), [[Point(10, 20), Point(11, 20), Point(13, 17), Point(13, 22)], [Point(15, 25), Point(16, 26)]])
        XCTAssertEqual(WorldMap.position(lat: 45.5, lon: -73.5), Point(1065, 445))
        XCTAssertThrowsError(try WorldMap(script: "nothing"))
    }

    func testTheShippedMap() throws {
        #if canImport(Darwin)
        let url = try XCTUnwrap(Bundle.main.url(forResource: "world-110m", withExtension: "js"))
        #else
        let url = URL(fileURLWithPath: "Tests/world-110m.js")
        #endif
        let map = try WorldMap(script: String(contentsOf: url, encoding: .utf8))
        XCTAssertGreaterThan(map.outlines.count, 200)
        XCTAssertTrue(map.outlines.joined().allSatisfy { (-1...3601).contains($0.x) && (-1...1801).contains($0.y) })
    }
}
