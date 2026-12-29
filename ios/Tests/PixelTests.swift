import XCTest
@testable import VaultPhotos

final class PixelTests: XCTestCase {
    /// Grey with a red square from (20,20) to (40,40).
    private var square: Bitmap {
        let image = Bitmap(width: 80, height: 60, color: RGB(0.5, 0.5, 0.5), alpha: 1)
        return Retouch.fill(image, RGB(1, 0, 0), through: .rectangle(width: 80, height: 60, from: Point(20, 20), to: Point(40, 40)))
    }

    func testShapes() {
        let box = Mask.rectangle(width: 80, height: 60, from: Point(20, 20), to: Point(40.5, 40))
        XCTAssertEqual(box.bounds, IntRect(x: 20, y: 20, width: 21, height: 20))
        XCTAssertEqual(box.values[25 * 80 + 40], 128, accuracy: 1)
        let round = Mask.ellipse(width: 80, height: 60, from: Point(10, 10), to: Point(50, 50))
        let area = round.values.reduce(0) { $0 + Double($1) } / 255
        XCTAssertEqual(area, .pi * 400, accuracy: 6)
        XCTAssertTrue(Mask.polygon(width: 10, height: 10, [Point(-5, -5), Point(-2, -5), Point(-2, -1)]).isEmpty)
        XCTAssertTrue(Mask.polygon(width: 10, height: 10, [Point(0, 20), Point(5, 30), Point(9, 20)]).isEmpty)
    }

    func testCombining() {
        let a = Mask.rectangle(width: 20, height: 10, from: Point(0, 0), to: Point(10, 10)), b = Mask.rectangle(width: 20, height: 10, from: Point(5, 0), to: Point(15, 10))
        XCTAssertEqual(a.combined(with: b, .add).bounds?.width, 15)
        XCTAssertEqual(a.combined(with: b, .subtract).bounds?.width, 5)
        XCTAssertEqual(a.combined(with: b, .intersect).bounds, IntRect(x: 5, y: 0, width: 5, height: 10))
        XCTAssertEqual(a.inverted().bounds?.x, 10)
    }

    func testWand() {
        let image = square
        XCTAssertEqual(Mask.wand(image, seed: Point(30, 30), tolerance: 20, contiguous: true).bounds, IntRect(x: 20, y: 20, width: 20, height: 20))
        XCTAssertEqual(Mask.wand(image, seed: Point(1, 1), tolerance: 20, contiguous: true).values[30 * 80 + 30], 0)
        XCTAssertEqual(Mask.colorRange(image, samples: [RGB(1, 0, 0)], fuzziness: 30).bounds, IntRect(x: 20, y: 20, width: 20, height: 20))
    }

    func testGrowAndFeather() {
        let box = Mask.rectangle(width: 80, height: 60, from: Point(20, 20), to: Point(40, 40))
        XCTAssertEqual(box.grown(by: 5).bounds, IntRect(x: 15, y: 15, width: 30, height: 30))
        XCTAssertEqual(box.grown(by: -5).bounds, IntRect(x: 25, y: 25, width: 10, height: 10))
        XCTAssertEqual(box.grown(by: 30).bounds, IntRect(x: 0, y: 0, width: 70, height: 60))
        let soft = box.feathered(3)
        XCTAssertEqual(soft.values[30 * 80 + 30], 255)
        XCTAssertEqual(soft.values[30 * 80 + 20], 140, accuracy: 25)
        XCTAssertEqual(soft.values[30 * 80 + 5], 0)
    }

    func testPaintStaysInsideStrokeAndSelection() {
        let image = Bitmap(width: 100, height: 40, color: RGB(1, 1, 1), alpha: 1)
        let stroke = Stroke(points: [Point(10, 20), Point(90, 20)], size: 10, hardness: 1)
        let half = Mask.rectangle(width: 100, height: 40, from: Point(0, 0), to: Point(50, 40))
        let out = Retouch.apply(.paint(RGB(0, 0, 0)), stroke: stroke, to: image, selection: half)
        XCTAssertEqual(out.color(x: 30, y: 20).color.x, 0, accuracy: 0.01)
        XCTAssertEqual(out.color(x: 70, y: 20).color.x, 1)
        XCTAssertEqual(out.color(x: 30, y: 30).color.x, 1)
        XCTAssertTrue(Retouch.apply(.erase, stroke: Stroke(points: [Point(-500, -500)], size: 10, hardness: 1), to: image) === image)
        XCTAssertEqual(Retouch.apply(.erase, stroke: stroke, to: image).color(x: 30, y: 20).alpha, 0)
    }

    func testHealCoversASpot() {
        // A left to right ramp with a dark spot: the ramp has to come back
        let ramp = Retouch.fill(Bitmap(width: 200, height: 120, color: RGB(), alpha: 1), RGB(0.3, 0.3, 0.3), to: RGB(0.8, 0.8, 0.8), a: Point(0, 0), b: Point(200, 0), through: nil)
        let spotted = Retouch.apply(.paint(RGB(0, 0, 0)), stroke: Stroke(points: [Point(100, 60)], size: 10, hardness: 1), to: ramp)
        let healed = Retouch.apply(.heal, stroke: Stroke(points: [Point(100, 60)], size: 18, hardness: 0.9), to: spotted)
        XCTAssertEqual(spotted.color(x: 100, y: 60).color.x, 0, accuracy: 0.01)
        for x in [96, 100, 104] { XCTAssertEqual(healed.color(x: x, y: 60).color.x, ramp.color(x: x, y: 60).color.x, accuracy: 0.04) }
        XCTAssertEqual(healed.color(x: 60, y: 60).color.x, ramp.color(x: 60, y: 60).color.x)
    }

    func testEveryEffectKeepsAValidPicture() {
        let image = square, stroke = Stroke(points: [Point(15, 30), Point(45, 32), Point(79, 59)], size: 14, hardness: 0.4, opacity: 0.8)
        let effects: [Retouch.Effect] = [.dodge(.midtones), .burn(.shadows), .saturate, .desaturate, .blur, .sharpen, .clone(Point(-12, 4)), .heal, .smudge, .push, .bloat, .pucker, .twirl(clockwise: true)]
        for effect in effects {
            let out = Retouch.apply(effect, stroke: stroke, to: image)
            XCTAssertEqual(out.color(x: 60, y: 5).color, image.color(x: 60, y: 5).color, "\(effect) reached outside the stroke")
            for i in 0..<out.width * out.height { XCTAssertLessThanOrEqual(max(out.data[i * 4], out.data[i * 4 + 1], out.data[i * 4 + 2]), out.data[i * 4 + 3]) }
        }
        for kind in Retouch.Stylize.allCases { XCTAssertEqual(Retouch.stylize(image, kind, amount: 0.5).data.count, image.data.count) }
    }

    func testPushMovesPixelsAlong() {
        let out = Retouch.apply(.push, stroke: Stroke(points: [Point(38, 30), Point(46, 30)], size: 24, hardness: 0.5), to: square)
        XCTAssertGreaterThan(out.color(x: 42, y: 30).color.x, 0.9, "the red edge should have followed the finger")
    }

    func testRedEye() {
        let image = Retouch.fill(Bitmap(width: 30, height: 30, color: RGB(0.8, 0.7, 0.6), alpha: 1), RGB(0.8, 0.1, 0.1), through: .ellipse(width: 30, height: 30, from: Point(10, 10), to: Point(20, 20)))
        let out = Retouch.redEye(image, from: Point(8, 8), to: Point(22, 22))
        XCTAssertLessThan(out.color(x: 15, y: 15).color.x, 0.35)
        XCTAssertEqual(out.color(x: 9, y: 15).color.x, image.color(x: 9, y: 15).color.x, accuracy: 0.01)
    }

    func testHairFixTakesWispsOnly() {
        // A head with one thin strand sticking out to the right
        let head = Mask.ellipse(width: 400, height: 400, from: Point(100, 60), to: Point(300, 260))
        let strand = Mask.rectangle(width: 400, height: 400, from: Point(295, 150), to: Point(312, 152))
        let body = Mask.rectangle(width: 400, height: 400, from: Point(120, 240), to: Point(280, 400))
        let hair = head.combined(with: strand, .add), mask = HairFix.flyaways(hair: hair, person: hair.combined(with: body, .add), strength: 0.5)
        XCTAssertGreaterThan(mask.values[151 * 400 + 308], 200, "the strand is to be removed")
        XCTAssertEqual(mask.values[150 * 400 + 200], 0, "the head stays")
        XCTAssertEqual(mask.values[330 * 400 + 200], 0, "the body stays")
        XCTAssertEqual(mask.values[20 * 400 + 20], 0, "the background far away stays")
    }

    func testEdgeSnap() {
        let snapped = EdgeMap(square).snap(Point(24, 30), radius: 8)
        XCTAssertEqual(snapped.x, 20, accuracy: 1.5)
    }

    func testHairFixLeavesTheBackgroundAlone() {
        let head = Mask.ellipse(width: 400, height: 400, from: Point(100, 60), to: Point(300, 260))
        XCTAssertTrue(HairFix.flyaways(hair: head, person: head, strength: 1).isEmpty, "a smooth head has no wisps")
        let strand = Mask.rectangle(width: 400, height: 400, from: Point(295, 150), to: Point(312, 152)), hair = head.combined(with: strand, .add)
        let mask = HairFix.flyaways(hair: hair, person: hair, strength: 1)
        XCTAssertGreaterThan(mask.values[151 * 400 + 308], 200)
        XCTAssertEqual(mask.values[165 * 400 + 306], 0, "beside the head, but no strand")
        XCTAssertEqual(mask.values[160 * 400 + 92], 0, "the other side of the head")
    }

    func testMasksMultiply() {
        let half = Mask(width: 4, height: 1, values: [0, 128, 255, 128]), other = Mask(width: 4, height: 1, values: [255, 128, 255, 0])
        XCTAssertEqual(half.times(other).values, [0, 64, 255, 0])
    }

    func testWhiteBehindIsTakenOutAgain() {
        var see = Bitmap(width: 3, height: 1, color: RGB(1, 0, 0), alpha: 0.5)
        XCTAssertNotNil(see.transparency)
        let solid = Bitmap(width: 3, height: 1, color: RGB(1, 0.5, 0.5), alpha: 1)
        XCTAssertNil(solid.transparency)
        see = solid.offWhite(see.transparency!)
        let c = see.color(x: 1, y: 0)
        XCTAssertEqual(c.alpha, 0.5, accuracy: 0.01)
        XCTAssertEqual(c.color.x, 1, accuracy: 0.02); XCTAssertEqual(c.color.y, 0, accuracy: 0.02)
        XCTAssertEqual(solid.offWhite(Mask(width: 3, height: 1)).color(x: 0, y: 0).alpha, 0)
    }

    func testALargeHealIsQuick() {
        let ramp = Retouch.fill(Bitmap(width: 1400, height: 900, color: RGB(), alpha: 1), RGB(0.3, 0.3, 0.3), to: RGB(0.8, 0.8, 0.8), a: Point(0, 0), b: Point(1400, 0), through: nil)
        let spotted = Retouch.apply(.paint(RGB(0, 0, 0)), stroke: Stroke(points: [Point(700, 450)], size: 300, hardness: 1), to: ramp)
        let start = Date(), healed = Retouch.apply(.heal, stroke: Stroke(points: [Point(700, 450)], size: 340, hardness: 0.9), to: spotted)
        print("large heal: \(Date().timeIntervalSince(start)) s")
        for x in [600, 700, 800] { XCTAssertEqual(healed.color(x: x, y: 450).color.x, ramp.color(x: x, y: 450).color.x, accuracy: 0.05) }
    }
}
