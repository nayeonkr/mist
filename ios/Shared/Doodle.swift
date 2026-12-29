import UIKit

// mist 서버: 컴퓨터용·휴대폰 웹페이지와 같은 서버예요
enum MistServer {
    static let base = URL(string: "https://mist-relay-gtsy3.fly.dev")!

    /// 방의 가장 최근 낙서 1개. 아직 아무것도 없으면 nil
    static func latest(room: String) async throws -> Latest? {
        var req = URLRequest(url: base.appendingPathComponent("latest"), timeoutInterval: 15)
        req.setValue(room, forHTTPHeaderField: "x-mist-room")   // 방 코드는 주소에 남지 않게 헤더로 보내요
        req.cachePolicy = .reloadIgnoringLocalCacheData
        let (data, res) = try await URLSession.shared.data(for: req)
        guard let http = res as? HTTPURLResponse else { return nil }
        if http.statusCode == 204 { return nil }
        guard http.statusCode == 200 else { throw URLError(.badServerResponse) }
        return try JSONDecoder().decode(Latest.self, from: data)
    }

    static func isValidRoom(_ s: String) -> Bool {
        s.range(of: "^[A-Z0-9]{6,12}$", options: .regularExpression) != nil
    }
}

struct Latest: Decodable {
    let id: String
    let name: String
    let d: String
    let aspect: Double
    let at: Double          // 서버 시간 (밀리초)

    var date: Date { Date(timeIntervalSince1970: at / 1000) }
}

/// 낙서 한 획: 색, 굵기(그린 칸 너비의 1/1000), 0~1 좌표들
struct Stroke {
    let color: UIColor
    let width: Double
    let points: [CGPoint]
}

enum Doodle {
    static let prec = 10000.0

    /// 컴퓨터용 mist와 같은 형식이에요. 받은 데이터는 믿지 않고 하나하나 확인해요
    static func decode(_ d: String) -> [Stroke]? {
        guard let data = d.data(using: .utf8),
              let raw = try? JSONSerialization.jsonObject(with: data) as? [[Any]],
              !raw.isEmpty, raw.count <= 2000 else { return nil }
        var out: [Stroke] = []
        for s in raw {
            guard s.count == 3,
                  let hex = s[0] as? String, let color = UIColor(hex: hex),
                  let w = (s[1] as? NSNumber)?.doubleValue, w > 0, w <= 50,
                  let p = s[2] as? [NSNumber], !p.isEmpty, p.count % 2 == 0 else { return nil }
            var pts: [CGPoint] = []
            pts.reserveCapacity(p.count / 2)
            for i in stride(from: 0, to: p.count, by: 2) {
                let x = p[i].doubleValue, y = p[i + 1].doubleValue
                guard (0...prec).contains(x), (0...prec).contains(y) else { return nil }
                pts.append(CGPoint(x: x / prec, y: y / prec))
            }
            out.append(Stroke(color: color, width: w, points: pts))
        }
        return out
    }

    /// 사진이면 data:image/...;base64,... 형식이에요
    static func photo(_ d: String) -> UIImage? {
        guard d.hasPrefix("data:image/"), let comma = d.firstIndex(of: ",") else { return nil }
        guard let data = Data(base64Encoded: String(d[d.index(after: comma)...])) else { return nil }
        return UIImage(data: data)
    }

    /// 위젯 칸 크기에 맞춰 낙서(또는 사진)를 그림 한 장으로 만들어요
    static func render(_ item: Latest, size: CGSize, scale: CGFloat = 2, bottomInset: CGFloat = 0) -> UIImage? {
        guard size.width > 0, size.height > 0 else { return nil }
        let format = UIGraphicsImageRendererFormat()
        format.scale = scale
        format.opaque = true

        if let img = photo(item.d) {
            // 사진은 칸을 꽉 채우게 잘라서 넣어요
            return UIGraphicsImageRenderer(size: size, format: format).image { _ in
                let k = max(size.width / img.size.width, size.height / img.size.height)
                let w = img.size.width * k, h = img.size.height * k
                img.draw(in: CGRect(x: (size.width - w) / 2, y: (size.height - h) / 2, width: w, height: h))
            }
        }

        guard let strokes = decode(item.d) else { return nil }
        let aspect = min(4, max(0.25, item.aspect))
        // 그림이 있는 부분만 잘라서 크게 보여줘요 (휴대폰 칸이 작아서)
        var minX = 1.0, minY = 1.0, maxX = 0.0, maxY = 0.0
        for s in strokes { for p in s.points {
            minX = min(minX, p.x); minY = min(minY, p.y); maxX = max(maxX, p.x); maxY = max(maxY, p.y)
        } }
        let maxW = strokes.map(\.width).max() ?? 8
        let padN = maxW / 1000 + 0.02
        minX = max(0, minX - padN); maxX = min(1, maxX + padN)
        minY = max(0, minY - padN * aspect); maxY = min(1, maxY + padN * aspect)
        // 원래 그린 칸에서의 크기 (가로 = 1 기준)
        let boxW = max(0.05, maxX - minX), boxH = max(0.05, (maxY - minY) / aspect)

        let pad: CGFloat = 12
        let avail = CGSize(width: size.width - pad * 2, height: size.height - pad * 2 - bottomInset)   // 아래쪽 이름표 자리는 비워요
        let k = min(avail.width / boxW, avail.height / boxH)          // 원래 칸 너비 1 → k 포인트
        let fullW = k, fullH = k / aspect                              // 원래 칸 전체 크기
        let ox = (size.width - boxW * k) / 2 - minX * fullW
        let oy = (size.height - bottomInset - boxH * k) / 2 - minY * fullH

        return UIGraphicsImageRenderer(size: size, format: format).image { ctx in
            UIColor.white.setFill()
            ctx.fill(CGRect(origin: .zero, size: size))
            let g = ctx.cgContext
            g.setLineCap(.round); g.setLineJoin(.round)
            g.setShadow(offset: .zero, blur: 2, color: UIColor.black.withAlphaComponent(0.18).cgColor)   // 흰 펜도 보이게
            for s in strokes {
                let lw = max(1.5, s.width / 1000 * fullW)
                let pts = s.points.map { CGPoint(x: ox + $0.x * fullW, y: oy + $0.y * fullH) }
                g.setStrokeColor(s.color.cgColor); g.setFillColor(s.color.cgColor)
                g.setLineWidth(lw)
                if pts.count == 1 {
                    g.fillEllipse(in: CGRect(x: pts[0].x - lw / 2, y: pts[0].y - lw / 2, width: lw, height: lw))
                    continue
                }
                let path = UIBezierPath()
                path.move(to: pts[0])
                if pts.count > 2 {
                    for i in 1..<(pts.count - 1) {
                        let mid = CGPoint(x: (pts[i].x + pts[i + 1].x) / 2, y: (pts[i].y + pts[i + 1].y) / 2)
                        path.addQuadCurve(to: mid, controlPoint: pts[i])
                    }
                }
                path.addLine(to: pts[pts.count - 1])
                g.addPath(path.cgPath)
                g.strokePath()
            }
        }
    }
}

extension UIColor {
    convenience init?(hex: String) {
        guard hex.range(of: "^#[0-9a-fA-F]{6}$", options: .regularExpression) != nil,
              let v = UInt32(hex.dropFirst(), radix: 16) else { return nil }
        self.init(red: CGFloat((v >> 16) & 0xff) / 255, green: CGFloat((v >> 8) & 0xff) / 255,
                  blue: CGFloat(v & 0xff) / 255, alpha: 1)
    }
}
