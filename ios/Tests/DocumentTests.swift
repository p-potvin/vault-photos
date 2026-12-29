import XCTest
@testable import VaultPhotos

final class DocumentTests: XCTestCase {
    static var sample: EditorDocument {
        let base = Retouch.fill(Bitmap(width: 60, height: 40, color: RGB(), alpha: 1), RGB(0.1, 0.4, 0.9), to: RGB(1, 0.8, 0.2), a: Point(0, 0), b: Point(60, 0), through: nil)
        var doc = EditorDocument(name: "Sample", image: base)
        var spot = Layer(name: "Été 夏", content: .raster(Bitmap(width: 10, height: 8, color: RGB(1, 0, 0), alpha: 0.5)), transform: .translation(12, 9))
        spot.opacity = 0.6; spot.blend = .colorDodge; spot.clipped = true
        spot.mask = Mask.rectangle(width: 60, height: 40, from: Point(0, 0), to: Point(17, 40))
        doc.insert(spot)
        var look = AdjustParams()
        look.warmth = 0.4; look.hslBands = ["blue": Band(h: 10, s: 0.2, l: 0)]
        doc.insert(Layer(name: "Warmer", content: .adjustment(look)))
        var words = TextSpec()
        words.text = "Hello"; words.size = 20
        doc.insert(Layer(name: "Hello", content: .text(words), transform: .translation(5, 6)))
        doc.savedSelections = [SavedSelection(name: "Left", mask: spot.mask!)]
        var corner = PathPoint(Point(10, 10))
        corner.pull(to: Point(20, 10))
        doc.paths = [VectorPath(name: "Path 1", subpaths: [Subpath(closed: true, points: [corner, PathPoint(Point(30, 30)), PathPoint(Point(5, 30))])])]
        return doc
    }

    func testProjectRoundTrip() throws {
        let doc = Self.sample, (back, warnings) = try Vpdoc.read(try Vpdoc.write(doc, codec: TinyPNG.codec), codec: TinyPNG.codec)
        XCTAssertEqual(warnings, [])
        XCTAssertEqual(back.layers.map(\.name), doc.layers.map(\.name))
        XCTAssertEqual([back.width, back.height], [60, 40])
        XCTAssertEqual(back.layers[0].bitmap?.data, doc.layers[0].bitmap?.data)
        XCTAssertEqual(back.layers[1].mask, doc.layers[1].mask)
        XCTAssertEqual(back.layers[1].blend, .colorDodge)
        XCTAssertEqual(back.layers[1].transform.wholePixelOffset?.x, 12)
        XCTAssertTrue(back.layers[1].clipped)
        guard case .adjustment(let look) = back.layers[2].content, case .text(let words) = back.layers[3].content else { return XCTFail("layer kinds") }
        XCTAssertEqual(look.warmth, 0.4)
        XCTAssertEqual(words.text, "Hello")
        XCTAssertEqual(back.layers[3].transform.tx, 5, accuracy: 0.01)
        XCTAssertEqual(back.savedSelections.first?.mask, doc.savedSelections.first?.mask)
        XCTAssertEqual(back.paths, doc.paths)
        XCTAssertEqual(back.activeID, doc.activeID)
    }

    func testPhotoshopRoundTrip() throws {
        let doc = Self.sample, (back, _) = try Psd.read(try Psd.write(doc, codec: TinyPNG.codec))
        XCTAssertEqual(back.layers.map(\.name), ["Background", "Été 夏", "Hello"])
        XCTAssertEqual(back.layers[0].bitmap?.data, doc.layers[0].bitmap?.data)
        XCTAssertEqual(back.layers[1].blend, .colorDodge)
        XCTAssertEqual(back.layers[1].opacity, 0.6, accuracy: 0.003)
        XCTAssertEqual(back.layers[1].mask, doc.layers[1].mask)
        XCTAssertTrue(back.layers[1].clipped)
    }

    func testDamagedFilesAreRefusedNotFatal() throws {
        let project = try Vpdoc.write(Self.sample, codec: TinyPNG.codec), psd = try Psd.write(Self.sample, codec: TinyPNG.codec)
        for cut in [0, 3, 30, 200, 900] {
            XCTAssertThrowsError(try Vpdoc.read(project.prefix(cut), codec: TinyPNG.codec))
            XCTAssertThrowsError(try Psd.read(psd.prefix(cut)))
        }
        // Every byte of the first part changed in turn: an error or a document, never a crash
        for i in stride(from: 0, to: min(700, psd.count), by: 3) {
            var bad = psd
            bad[i] ^= 0xff
            _ = try? Psd.read(bad)
        }
        for i in stride(from: 40, to: project.count, by: 97) {
            var bad = project
            bad[i] ^= 0xff
            _ = try? Vpdoc.read(bad, codec: PictureCodec(encodePNG: TinyPNG.codec.encodePNG, decodePNG: { _ in Bitmap(width: 60, height: 40) }, pixels: TinyPNG.codec.pixels, merged: TinyPNG.codec.merged))
        }
    }

    func testCanvasChangesMoveEverything() {
        var doc = Self.sample
        let corner = Point(12, 9)
        doc.rotateRight()
        XCTAssertEqual([doc.width, doc.height], [40, 60])
        let turned = doc.layers[1].transform.apply(Point(0, 0))
        XCTAssertEqual(turned.x, 40 - corner.y, accuracy: 1e-9); XCTAssertEqual(turned.y, corner.x, accuracy: 1e-9)
        XCTAssertEqual(doc.layers[1].mask?.width, 40)
        doc.rotateLeft()
        XCTAssertEqual(doc.layers[1].transform.wholePixelOffset?.x, 12)
        XCTAssertEqual(doc.layers[1].mask, Self.sample.layers[1].mask)
        doc.crop(to: IntRect(x: 10, y: 5, width: 20, height: 20))
        XCTAssertEqual(doc.layers[1].transform.wholePixelOffset?.x, 2)
        XCTAssertEqual(doc.layers[1].mask?.bounds?.width, 7)
        doc.flip(horizontal: true)
        XCTAssertEqual(doc.layers[1].transform.apply(Point(0, 0)).x, 18, accuracy: 1e-9)
    }

    func testStraightenedBoxFits() {
        for angle in [0.0, 0.1, -0.4, 0.78] {
            let (w, h) = EditorDocument.straightenedSize(width: 400, height: 300, angle: angle)
            for (x, y) in [(w / 2, h / 2), (w / 2, -h / 2)] {
                let p = Affine.rotation(angle).apply(Point(x, y))
                XCTAssertLessThanOrEqual(abs(p.x), 200.001); XCTAssertLessThanOrEqual(abs(p.y), 150.001)
            }
        }
    }

    func testAffine() {
        let t = Affine.rotation(0.7).then(.scale(2, 3)).then(.translation(5, -4)), p = Point(3, 8), back = t.inverse.apply(t.apply(p))
        XCTAssertEqual(back.x, 3, accuracy: 1e-9); XCTAssertEqual(back.y, 8, accuracy: 1e-9)
    }

    func testHistory() {
        var doc = Self.sample, history = History(doc)
        doc.layers[0].opacity = 0.5; history.push("Opacity", doc)
        doc.layers[0].opacity = 0.2; history.replaceCurrent(doc)
        XCTAssertEqual(history.steps.count, 2)
        history.go(to: 0)
        XCTAssertEqual(history.current.layers[0].opacity, 1)
        history.push("Other", doc)
        XCTAssertFalse(history.canRedo)
        history.byteLimit = 1
        history.push("More", doc); history.push("Most", doc)
        XCTAssertEqual(history.steps.count, 2, "one step back always stays")
    }

    func testUndoCountsMasks() {
        let size = 300
        var doc = EditorDocument(name: "Masks", image: Bitmap(width: size, height: size)), history = History(doc)
        history.byteLimit = size * size * 4 + size * size * 5
        for i in 1...12 {
            doc.selection = Mask.rectangle(width: size, height: size, from: Point(0, 0), to: Point(Double(i * 10), 50))
            history.push("Select", doc)
        }
        XCTAssertLessThan(history.steps.count, 8, "each selection takes room")
        XCTAssertGreaterThan(history.steps.count, 3)
        // The same mask in many steps is there once
        history = History(doc)
        history.byteLimit = size * size * 4 + size * size * 5
        for i in 1...12 { doc.layers[0].opacity = Double(i) / 20; history.push("Opacity", doc) }
        XCTAssertEqual(history.steps.count, 13)
    }

    func testDesktopSlidersComeAlong() throws {
        func project(_ live: [String: Any]) throws -> (EditorDocument, warnings: [FileNote]) {
            var files = try Zip.read(try Vpdoc.write(EditorDocument(name: "Desk", image: Bitmap(width: 6, height: 4)), codec: TinyPNG.codec))
            var manifest = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(files["manifest.json"])) as? [String: Any])
            manifest["liveAdjustments"] = live
            files["manifest.json"] = try JSONSerialization.data(withJSONObject: manifest)
            return try Vpdoc.read(Zip.write(files.map { (name: $0.key, data: $0.value) }), codec: TinyPNG.codec)
        }
        let (doc, notes) = try project(["exposure": 0.5, "contrast": 1, "saturate": 1, "brightness": 1])
        guard doc.layers.count == 2, case .adjustment(let p) = doc.layers[1].content else { return XCTFail("no adjustment on top") }
        XCTAssertEqual(p.exposure, 0.5)
        XCTAssertEqual(notes, [])
        XCTAssertEqual(try project(["exposure": 0, "contrast": 1, "blurFocus": 0.5, "polarCoords": "none", "depthMap": NSNull()]).0.layers.count, 1, "sliders at rest add nothing")
        XCTAssertEqual(try project(["waveAmp": 12]).warnings.count, 1)
    }

    func testOriginSurvivesTheProject() throws {
        var doc = Self.sample
        doc.origin = Data([1, 2, 3])
        XCTAssertEqual(try Vpdoc.read(try Vpdoc.write(doc, codec: TinyPNG.codec), codec: TinyPNG.codec).0.origin, doc.origin)
        XCTAssertNil(try Vpdoc.read(try Vpdoc.write(Self.sample, codec: TinyPNG.codec), codec: TinyPNG.codec).0.origin)
    }

    func testPhotoshopKeepsItsColourProfile() throws {
        var codec = TinyPNG.codec, doc = Self.sample, asked: [Data] = []
        codec.profile = { Data($0 ? [9, 8, 7] : [1, 2]) }
        doc.wideGamut = true
        let file = try Psd.write(doc, codec: codec)
        let (back, _) = try Psd.read(file) { icc in
            asked.append(icc)
            return ColorProfile(wideGamut: true) { image in Bitmap(width: image.width, height: image.height, color: RGB(0, 1, 0), alpha: 1) }
        }
        XCTAssertEqual(asked, [Data([9, 8, 7])])
        XCTAssertTrue(back.wideGamut)
        XCTAssertEqual(back.layers[0].bitmap?.color(x: 3, y: 3).color, RGB(0, 1, 0))
        XCTAssertFalse(try Psd.read(file).0.wideGamut)
        XCTAssertEqual(try Psd.read(try Psd.write(doc, codec: TinyPNG.codec)) { _ in XCTFail("no profile in it"); return nil }.0.layers.count, 3)
    }
}
