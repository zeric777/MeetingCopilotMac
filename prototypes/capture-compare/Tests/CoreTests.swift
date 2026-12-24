import Foundation
import CoreGraphics

@main struct CoreTests {
    static func main() throws {
        var count = 0
        func check(_ value: @autoclosure () -> Bool, _ name: String) {
            guard value() else { fputs("FAIL \(name)\n", stderr); exit(1) }; count += 1
        }
        let rows = [WindowRecord(id: 1, owner: 9, layer: 0, width: 100, height: 100),
                    WindowRecord(id: 2, owner: 8, layer: 3, width: 100, height: 100),
                    WindowRecord(id: 3, owner: 8, layer: 0, width: 10, height: 10),
                    WindowRecord(id: 4, owner: 8, layer: 0, width: 500, height: 200),
                    WindowRecord(id: 5, owner: 8, layer: 0, width: 500, height: 200)]
        check(CaptureRules.target(owner: 8, ordered: rows, available: [1,2,3,4,5]) == 4, "front normal target")
        check(CaptureRules.target(owner: 7, ordered: rows, available: [1,2,3,4]) == nil, "no cross-app fallback")
        check(CaptureRules.target(owner: 8, ordered: rows, available: [5]) == 5, "stale inventory")
        check(CaptureRules.target(owner: 8, ordered: rows, available: [4,5], exact: 5) == 5, "exact previous target")
        check(CaptureRules.target(owner: 8, ordered: rows, available: [4], exact: 5) == nil, "closed exact target does not switch")
        let size = try CaptureRules.dimensions(width: 500, height: 200, scale: 2)
        check(size.0 == 1000 && size.1 == 400, "retina size")
        for (w,h,s) in [(0.0,1.0,1.0),(-1,1,1),(Double.nan,1,1),(1,1,Double.infinity),(10000,10000,2)] {
            do { _ = try CaptureRules.dimensions(width: w,height: h,scale: s); check(false,"reject invalid dimensions") }
            catch { check(true,"reject invalid dimensions") }
        }
        check(CaptureRules.display(at: CGPoint(x: -10,y: 20),frames:[(1,CGRect(x: -100,y: 0,width: 100,height: 100)),(2,CGRect(x: 0,y: 0,width: 100,height: 100))]) == 1,"negative display origin")
        check(CaptureRules.display(at: CGPoint(x: 500,y: 500),frames:[]) == nil,"no silent display fallback")
        var writes = 0
        do { try copyCaptured({throw CaptureFailure.unavailable}, write:{_ in writes += 1; return true}); check(false,"capture failure") }
        catch { check(writes == 0,"failed capture leaves clipboard") }
        try copyCaptured({Data([1,2,3])}, write:{_ in writes += 1; return true})
        check(writes == 1,"one copy per success")
        do { try copyCaptured({Data()},write:{_ in writes += 1; return true}); check(false,"empty capture") }
        catch { check(writes == 1,"empty capture leaves clipboard") }
        do { try copyCaptured({Data([1])},write:{_ in false}); check(false,"write rejected") }
        catch { check((error as? CaptureFailure) == .clipboard,"copy error distinct") }
        let cs = CGColorSpaceCreateDeviceRGB()
        let ctx = CGContext(data:nil,width:32,height:32,bitsPerComponent:8,bytesPerRow:128,space:cs,bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue)!
        check(CaptureRules.summary(ctx.makeImage()!).emptyLooking,"transparent sample")
        ctx.setFillColor(CGColor(gray:1,alpha:1));ctx.fill(CGRect(x:0,y:0,width:32,height:32))
        check(!CaptureRules.summary(ctx.makeImage()!).emptyLooking,"visible control sample")
        print("PASS capture core: \(count) checks")
    }
}
