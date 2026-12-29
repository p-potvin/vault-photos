import Foundation

/// The country outlines the desktop app ships (renderer/world-110m.js): the map needs no tiles and no network.
struct WorldMap: Sendable {
    static let width = 3600.0, height = 1800.0
    let outlines: [[Point]]

    static func position(lat: Double, lon: Double) -> Point { Point((clamp(lon, -180, 180) + 180) * 10, (90 - clamp(lat, -90, 90)) * 10) }

    init(script: String) throws {
        struct File: Decodable { struct Country: Decodable { var d: String }; var countries: [Country] }
        guard let start = script.range(of: "WORLD_110M ="), let open = script[start.upperBound...].firstIndex(of: "{"), let close = script.lastIndex(of: "}") else {
            throw FileProblem(errorDescription: "The map could not be read")
        }
        outlines = try JSONDecoder().decode(File.self, from: Data(script[open...close].utf8)).countries.flatMap { Self.points($0.d) }
    }

    /// SVG `M`, relative `m` and `l`, and `z`: all the file uses.
    static func points(_ d: String) -> [[Point]] {
        var out: [[Point]] = [], line: [Point] = [], at = Point(0, 0), start = Point(0, 0), command: Character = "M", numbers: [Double] = [], number = ""
        func endNumber() {
            if let v = Double(number) { numbers.append(v) }
            number = ""
            guard numbers.count == 2 else { return }
            let p = Point(numbers[0], numbers[1])
            numbers = []
            switch command {
            case "M", "m":
                if line.count > 1 { out.append(line) }
                at = command == "M" ? p : at + p
                start = at; line = [at]
                command = command == "M" ? "L" : "l"
            case "L": at = p; line.append(at)
            default: at = at + p; line.append(at)
            }
        }
        for c in d {
            if c.isNumber || c == "." { number.append(c) }
            else if c == "-" { endNumber(); number = "-" }
            else if c.isLetter {
                endNumber()
                if c == "z" || c == "Z" { if line.count > 1 { out.append(line) }; line = []; at = start } else { command = c }
            } else { endNumber() }
        }
        endNumber()
        if line.count > 1 { out.append(line) }
        return out
    }
}
