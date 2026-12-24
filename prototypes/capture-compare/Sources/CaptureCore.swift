import Foundation
import CoreGraphics

struct WindowRecord: Equatable {
    let id: UInt32
    let owner: Int32
    let layer: Int
    let width: Double
    let height: Double
}

enum CaptureFailure: LocalizedError {
    case permission, noTarget, tooLarge, unavailable, clipboard, busy
    var errorDescription: String? {
        switch self {
        case .permission: return "尚未允许屏幕录制。请点击权限按钮，在系统设置中允许本工具后重新打开。"
        case .noTarget: return "没有找到可截取的目标窗口。请先点到目标 App，再按截屏快捷键；不会改截其他 App。"
        case .tooLarge: return "截图尺寸超过 4000 万像素上限，未更改剪贴板。"
        case .unavailable: return "ScreenCaptureKit 没有返回目标画面，未更改剪贴板。"
        case .clipboard: return "图片已生成，但未能写入剪贴板，请重试。"
        case .busy: return "上一张截图仍在处理，本次快捷键已忽略。"
        }
    }
}

/// The user's own capture shortcut. Modifier bits use the Carbon values expected by RegisterEventHotKey.
struct Shortcut: Codable, Equatable {
    static let command: UInt32 = 0x100, shift: UInt32 = 0x200, option: UInt32 = 0x800, control: UInt32 = 0x1000
    static let functionKeys: [UInt16: String] = [122:"F1",120:"F2",99:"F3",118:"F4",96:"F5",97:"F6",98:"F7",100:"F8",101:"F9",109:"F10",
        103:"F11",111:"F12",105:"F13",107:"F14",113:"F15",106:"F16",64:"F17",79:"F18",80:"F19",90:"F20"]
    static let namedKeys: [UInt16: String] = [49:"空格",36:"回车",48:"Tab",51:"删除",117:"向前删除",123:"←",124:"→",125:"↓",126:"↑",
        115:"Home",119:"End",116:"Page Up",121:"Page Down"]
    let keyCode: UInt16
    let modifiers: UInt32
    let key: String
    init(keyCode: UInt16, modifiers: UInt32, typed: String?) {
        self.keyCode = keyCode
        self.modifiers = modifiers & (Self.command | Self.shift | Self.option | Self.control)
        let shown = typed?.trimmingCharacters(in: .whitespacesAndNewlines.union(.controlCharacters)) ?? ""
        key = Self.functionKeys[keyCode] ?? Self.namedKeys[keyCode] ?? (shown.isEmpty ? "按键\(keyCode)" : shown.uppercased())
    }
    var label: String {
        [(Self.control,"Control"),(Self.option,"Option"),(Self.shift,"Shift"),(Self.command,"Command")]
            .filter { modifiers & $0.0 != 0 }.map { $0.1 }.joined(separator: "＋") + (modifiers == 0 ? "" : "＋") + key
    }
    func matches(keyCode: UInt16, modifiers: UInt32) -> Bool { self.keyCode == keyCode && self.modifiers == modifiers }
    /// nil means usable. A global shortcut must not swallow ordinary typing or everyday Command shortcuts.
    func rejection(systemShortcuts: [(UInt16, UInt32)]) -> String? {
        if modifiers & (Self.command | Self.option | Self.control) == 0 && Self.functionKeys[keyCode] == nil {
            return "请同时按住 Control、Option 或 Command，再按一个键。"
        }
        if modifiers == Self.command || modifiers == Self.command | Self.shift {
            return "\(label) 容易和复制、保存等常用快捷键冲突，请再加上 Control 或 Option。"
        }
        if systemShortcuts.contains(where: { matches(keyCode: $0.0, modifiers: $0.1) }) {
            return "\(label) 已被 macOS 系统快捷键使用，请换一组。"
        }
        return nil
    }
}

struct PixelSummary: Codable {
    let width: Int
    let height: Int
    let sampled: Int
    let visible: Int
    let nonDark: Int
    var emptyLooking: Bool { sampled > 0 && (visible == 0 || nonDark == 0) }
}

enum CaptureRules {
    static let maximumPixels = 40_000_000
    static func dimensions(width: Double, height: Double, scale: Double) throws -> (Int, Int) {
        guard width.isFinite, height.isFinite, scale.isFinite,
              width > 0, height > 0, scale > 0 else { throw CaptureFailure.tooLarge }
        let w = ceil(width * scale), h = ceil(height * scale)
        guard w.isFinite, h.isFinite, w <= Double(maximumPixels), h <= Double(maximumPixels),
              w * h <= Double(maximumPixels) else { throw CaptureFailure.tooLarge }
        return (Int(w), Int(h))
    }
    // `ordered` comes from the front-to-back WindowServer metadata list.
    static func target(owner: Int32, ordered: [WindowRecord], available: Set<UInt32>, exact: UInt32? = nil) -> UInt32? {
        ordered.first { row in
            row.owner == owner && row.layer == 0 && row.width >= 40 && row.height >= 40 &&
            available.contains(row.id) && (exact == nil || row.id == exact)
        }?.id
    }
    static func display(at point: CGPoint, frames: [(UInt32, CGRect)]) -> UInt32? {
        frames.first { $0.1.contains(point) }?.0
    }
    static func summary(_ image: CGImage) -> PixelSummary {
        let side = 64
        var bytes = [UInt8](repeating: 0, count: side * side * 4)
        let space = CGColorSpaceCreateDeviceRGB()
        let ok = bytes.withUnsafeMutableBytes { raw -> Bool in
            guard let context = CGContext(data: raw.baseAddress, width: side, height: side,
                    bitsPerComponent: 8, bytesPerRow: side * 4, space: space,
                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
            context.draw(image, in: CGRect(x: 0, y: 0, width: side, height: side)); return true
        }
        var visible = 0, nonDark = 0
        if ok {
            for i in stride(from: 0, to: bytes.count, by: 4) where bytes[i+3] > 8 {
                visible += 1
                if max(bytes[i], max(bytes[i+1], bytes[i+2])) > 16 { nonDark += 1 }
            }
        }
        return PixelSummary(width: image.width, height: image.height, sampled: ok ? side*side : 0,
                            visible: visible, nonDark: nonDark)
    }
}

// A failed capture never reaches a writer. A rejected write cannot be reported as copied.
func copyCaptured(_ make: () throws -> Data, write: (Data) -> Bool) throws {
    let png = try make()
    guard !png.isEmpty else { throw CaptureFailure.unavailable }
    guard write(png) else { throw CaptureFailure.clipboard }
}
