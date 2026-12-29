import Foundation

struct FileProblem: LocalizedError { var errorDescription: String? }

/// Little- and big-endian reads that throw instead of running past the end of a damaged file.
struct ByteReader {
    let bytes: [UInt8]
    var at = 0
    init(_ data: Data) { bytes = [UInt8](data) }

    mutating func u8() throws -> Int {
        guard at < bytes.count else { throw FileProblem(errorDescription: "The file ends too early") }
        defer { at += 1 }
        return Int(bytes[at])
    }
    mutating func big(_ n: Int) throws -> Int { var v = 0; for _ in 0..<n { v = v << 8 | (try u8()) }; return v }
    mutating func little(_ n: Int) throws -> Int { var v = 0; for i in 0..<n { v |= try u8() << (8 * i) }; return v }
    mutating func i16() throws -> Int { Int(Int16(truncatingIfNeeded: try big(2))) }
    mutating func i32() throws -> Int { Int(Int32(truncatingIfNeeded: try big(4))) }
    mutating func take(_ n: Int) throws -> ArraySlice<UInt8> {
        guard n >= 0, n <= bytes.count - at else { throw FileProblem(errorDescription: "The file ends too early") }
        defer { at += n }
        return bytes[at..<at + n]
    }
    mutating func seek(_ to: Int) throws {
        guard to >= 0, to <= bytes.count else { throw FileProblem(errorDescription: "The file ends too early") }
        at = to
    }
}

/// The small part of zip that a project needs: stored entries out, stored and deflated entries in.
enum Zip {
    /// A project's pictures are at most this big altogether once unpacked.
    static let limit = 2_000_000_000

    private static let crcTable: [UInt32] = (0..<256).map { n in (0..<8).reduce(UInt32(n)) { c, _ in c & 1 == 1 ? 0xEDB8_8320 ^ (c >> 1) : c >> 1 } }

    static func crc32(_ data: Data) -> UInt32 {
        ~data.withUnsafeBytes { (bytes: UnsafeRawBufferPointer) in bytes.reduce(UInt32.max) { crcTable[Int(($0 ^ UInt32($1)) & 255)] ^ ($0 >> 8) } }
    }

    static func write(_ files: [(name: String, data: Data)]) -> Data {
        var out = Data(), directory = Data()
        func add(_ value: Int, _ n: Int, to data: inout Data) { for i in 0..<n { data.append(UInt8(truncatingIfNeeded: value >> (8 * i))) } }
        for file in files {
            let name = Data(file.name.utf8), offset = out.count
            var common = Data()
            for (value, size) in [(20, 2), (0x800, 2), (0, 2), (0, 2), (0x21, 2), (Int(crc32(file.data)), 4), (file.data.count, 4), (file.data.count, 4), (name.count, 2), (0, 2)] {
                add(value, size, to: &common)
            }
            add(0x0403_4b50, 4, to: &out)
            out += common + name + file.data
            add(0x0201_4b50, 4, to: &directory)
            add(20, 2, to: &directory)
            directory += common
            for (value, size) in [(0, 2), (0, 2), (0, 2), (0, 4), (offset, 4)] { add(value, size, to: &directory) }
            directory += name
        }
        let start = out.count
        out += directory
        add(0x0605_4b50, 4, to: &out)
        for (value, size) in [(0, 2), (0, 2), (files.count, 2), (files.count, 2), (directory.count, 4), (start, 4), (0, 2)] { add(value, size, to: &out) }
        return out
    }

    static func read(_ data: Data) throws -> [String: Data] {
        var r = ByteReader(data)
        // The closing record is within the last 64 KB: a comment may follow it
        let signature: [UInt8] = [0x50, 0x4b, 5, 6]
        var end = r.bytes.count - 22
        while end >= 0, Array(r.bytes[end..<end + 4]) != signature { end = end > r.bytes.count - 65_558 ? end - 1 : -1 }
        guard end >= 0 else { throw FileProblem(errorDescription: "This isn't a project file") }
        try r.seek(end + 10)
        let count = try r.little(2)
        _ = try r.little(4)
        try r.seek(try r.little(4))
        var out: [String: Data] = [:], total = 0
        for _ in 0..<count {
            guard try r.little(4) == 0x0201_4b50 else { throw FileProblem(errorDescription: "The project file is damaged") }
            _ = try r.take(6)
            let method = try r.little(2)
            _ = try r.take(8)
            let packed = try r.little(4), size = try r.little(4), nameLength = try r.little(2), extra = try r.little(2), comment = try r.little(2)
            _ = try r.take(8)
            let offset = try r.little(4), name = String(decoding: try r.take(nameLength), as: UTF8.self)
            _ = try r.take(extra + comment)
            let next = r.at
            total += size
            guard total <= limit else { throw FileProblem(errorDescription: "The project is too big for this phone") }
            try r.seek(offset + 26)
            let localName = try r.little(2), localExtra = try r.little(2)
            _ = try r.take(localName + localExtra)
            let body = try r.take(packed)
            switch method {
            case 0: out[name] = Data(body)
            case 8: out[name] = try inflate(body, size: size)
            default: throw FileProblem(errorDescription: "The project is packed in a way this app can't read")
            }
            try r.seek(next)
        }
        return out
    }

    /// Raw deflate (RFC 1951).
    static func inflate(_ input: ArraySlice<UInt8>, size: Int) throws -> Data {
        struct Huffman {
            var counts = [Int](repeating: 0, count: 16), symbols: [Int]
            init(_ lengths: [Int]) {
                for l in lengths { counts[l] += 1 }
                counts[0] = 0
                var offsets = [Int](repeating: 0, count: 17)
                for l in 1..<16 { offsets[l + 1] = offsets[l] + counts[l] }
                symbols = [Int](repeating: 0, count: lengths.count)
                for (symbol, l) in lengths.enumerated() where l > 0 { symbols[offsets[l]] = symbol; offsets[l] += 1 }
            }
        }
        let damaged = FileProblem(errorDescription: "The project file is damaged")
        let source = Array(input)
        var at = 0, hold = 0, held = 0
        var out = [UInt8]()
        out.reserveCapacity(min(size, limit))
        func bits(_ n: Int) throws -> Int {
            while held < n {
                guard at < source.count else { throw damaged }
                hold |= Int(source[at]) << held; at += 1; held += 8
            }
            defer { hold >>= n; held -= n }
            return hold & ((1 << n) - 1)
        }
        func symbol(_ h: Huffman) throws -> Int {
            var code = 0, first = 0, index = 0
            for l in 1..<16 {
                code |= try bits(1)
                let count = h.counts[l]
                if code - count < first { return h.symbols[index + code - first] }
                index += count; first = (first + count) << 1; code <<= 1
            }
            throw damaged
        }
        let lengthBase = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258]
        let lengthBits = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0]
        let distanceBase = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577]
        let distanceBits = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13]
        var last = false
        while !last {
            last = try bits(1) == 1
            let kind = try bits(2)
            if kind == 0 {
                hold = 0; held = 0
                guard at + 4 <= source.count else { throw damaged }
                let n = Int(source[at]) | Int(source[at + 1]) << 8
                at += 4
                guard at + n <= source.count, out.count + n <= size else { throw damaged }
                out += source[at..<at + n]; at += n
                continue
            }
            var literals: Huffman, distances: Huffman
            if kind == 1 {
                literals = Huffman((0..<288).map { $0 < 144 ? 8 : $0 < 256 ? 9 : $0 < 280 ? 7 : 8 })
                distances = Huffman([Int](repeating: 5, count: 30))
            } else if kind == 2 {
                let nl = try bits(5) + 257, nd = try bits(5) + 1, nc = try bits(4) + 4
                var lengths = [Int](repeating: 0, count: 19)
                for i in 0..<nc { lengths[[16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15][i]] = try bits(3) }
                let codes = Huffman(lengths)
                var all: [Int] = []
                while all.count < nl + nd {
                    let s = try symbol(codes)
                    if s < 16 { all.append(s); continue }
                    guard s != 16 || !all.isEmpty else { throw damaged }
                    let value = s == 16 ? all[all.count - 1] : 0
                    let times = s == 16 ? 3 + (try bits(2)) : s == 17 ? 3 + (try bits(3)) : 11 + (try bits(7))
                    all += [Int](repeating: value, count: times)
                }
                guard all.count == nl + nd else { throw damaged }
                literals = Huffman(Array(all[0..<nl])); distances = Huffman(Array(all[nl...]))
            } else { throw damaged }
            while true {
                let s = try symbol(literals)
                if s == 256 { break }
                guard out.count < size else { throw damaged }
                if s < 256 { out.append(UInt8(s)); continue }
                guard s - 257 < 29 else { throw damaged }
                let length = lengthBase[s - 257] + (try bits(lengthBits[s - 257])), d = try symbol(distances)
                guard d < 30 else { throw damaged }
                let distance = distanceBase[d] + (try bits(distanceBits[d]))
                guard distance <= out.count, out.count + length <= size else { throw damaged }
                for _ in 0..<length { out.append(out[out.count - distance]) }
            }
        }
        guard out.count == size else { throw damaged }
        return Data(out)
    }
}
