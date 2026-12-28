import XCTest
@testable import VaultPhotos

/// `desktop-colors.json` holds colours worked out by the desktop editor's own code.
final class ColorTests: XCTestCase {
    private struct Fixture: Decodable { struct Case: Decodable { var out: [[Double]] }; var colors: [[Double]]; var cases: [Case] }

    static func fixture(_ name: String) throws -> Data {
        #if canImport(Darwin)
        return try Data(contentsOf: XCTUnwrap(Bundle(for: ColorTests.self).url(forResource: name, withExtension: "json")))
        #else
        return try Data(contentsOf: URL(fileURLWithPath: "Tests/\(name).json"))
        #endif
    }

    func testSameColoursAsTheDesktop() throws {
        let data = try Self.fixture("desktop-colors"), fixture = try JSONDecoder().decode(Fixture.self, from: data)
        let raw = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any]), cases = try XCTUnwrap(raw["cases"] as? [[String: Any]])
        for (n, item) in fixture.cases.enumerated() {
            let params = AdjustParams(json: try XCTUnwrap(cases[n]["params"] as? [String: Any]))
            XCTAssertNotEqual(params, .neutral, "case \(n) was not read")
            let transform = ColorTransform(params)
            for (i, color) in fixture.colors.enumerated() {
                let out = transform.apply(RGB(color[0], color[1], color[2]) / 255) * 255
                for c in 0..<3 { XCTAssertEqual(out[c], item.out[i][c], accuracy: 0.51, "case \(n), colour \(i), channel \(c)") }
            }
        }
    }

    func testNeutralChangesNothing() {
        XCTAssertFalse(AdjustParams.neutral.hasColorWork)
        let c = RGB(0.2, 0.5, 0.8), out = ColorTransform(.neutral).apply(c)
        for i in 0..<3 { XCTAssertEqual(out[i], c[i], accuracy: 1e-9) }
        var sharp = AdjustParams()
        sharp.sharpen = 1
        XCTAssertFalse(sharp.hasColorWork)
        sharp.hue = 10
        XCTAssertTrue(sharp.hasColorWork)
    }

    func testCubeTableMatchesTheFunction() {
        var p = AdjustParams()
        p.warmth = 0.3; p.saturate = 1.3
        let transform = ColorTransform(p), table = transform.cube(size: 17), i = ((4 * 17 + 8) * 17 + 12) * 16
        let red = table.withUnsafeBytes { (bytes: UnsafeRawBufferPointer) in bytes.loadUnaligned(fromByteOffset: i, as: Float.self) }
        XCTAssertEqual(Double(red), transform.apply(RGB(12, 8, 4) / 16).x, accuracy: 1e-5)
    }

    func testCubeFile() throws {
        let text = "TITLE \"Swap\"\nLUT_3D_SIZE 2\n" + (0..<8).map { "\($0 >> 2 & 1) \($0 >> 1 & 1) \($0 & 1)" }.joined(separator: "\n")
        let lut = try CubeLUT.parse(text), out = lut.apply(RGB(1, 0.5, 0), intensity: 1)
        XCTAssertEqual(lut.title, "Swap")
        XCTAssertEqual(out.x, 0, accuracy: 1e-6); XCTAssertEqual(out.y, 0.5, accuracy: 1e-6); XCTAssertEqual(out.z, 1, accuracy: 1e-6)
        XCTAssertEqual(try JSONDecoder().decode(CubeLUT.self, from: JSONEncoder().encode(lut)), lut)
        XCTAssertThrowsError(try CubeLUT.parse("LUT_3D_SIZE 3\n0 0 0"))
        XCTAssertThrowsError(try CubeLUT.parse("LUT_1D_SIZE 4"))
    }

    func testAutoEnhanceBrightensADarkPhoto() {
        let auto = AdjustParams.autoEnhance(Bitmap(width: 20, height: 20, color: RGB(0.15, 0.15, 0.2), alpha: 1))
        XCTAssertGreaterThan(auto.exposure, 0.3)
        XCTAssertGreaterThan(auto.warmth, 0)
    }

    func testParamsSurviveJson() {
        var p = AdjustParams()
        p.curves = Curves(rgb: [CurvePoint(x: 0, y: 0.1), CurvePoint(x: 1, y: 1)])
        p.hslBands = ["red": Band(h: 5, s: 0.2, l: 0)]
        XCTAssertEqual(AdjustParams(json: p.json), p)
        XCTAssertEqual(AdjustParams(json: ["contrast": "not a number", "unknown": 3, "saturate": 1.5]).saturate, 1.5)
    }
}
