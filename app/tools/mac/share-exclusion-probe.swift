import Foundation
import AppKit
import ScreenCaptureKit
import ImageIO
@main struct Probe {
 static func emit(_ value:[String:Any]){let data=try! JSONSerialization.data(withJSONObject:value,options:[.sortedKeys]);print(String(data:data,encoding:.utf8)!)}
 @MainActor static func main() async {
  _ = NSApplication.shared; NSApp.setActivationPolicy(.prohibited)
  let args=CommandLine.arguments
  guard (args.count==3 || args.count==4),let id=UInt32(args[1]) else{emit(["status":"invalid-arguments"]);return}
  guard CGPreflightScreenCaptureAccess() else{emit(["status":"permission-not-granted","requested":false]);return}
  do{
   let content=try await SCShareableContent.excludingDesktopWindows(true,onScreenWindowsOnly:true)
   guard let window=content.windows.first(where:{$0.owningApplication?.bundleIdentifier=="dev.meetingcopilot.mac.port.Tests" && (id==0 || $0.windowID==id)}),window.owningApplication?.bundleIdentifier=="dev.meetingcopilot.mac.port.Tests" else{emit(["status":"refused-non-test-window"]);return}
   let config=SCStreamConfiguration();config.width=Int(window.frame.width);config.height=Int(window.frame.height);config.showsCursor=false
   let filter:SCContentFilter
   if args.count==4 && args[3]=="display" {
    guard let display=content.displays.filter({$0.frame.intersects(window.frame)}).max(by:{a,b in let x=a.frame.intersection(window.frame),y=b.frame.intersection(window.frame);return x.width*x.height<y.width*y.height}) else{emit(["status":"no-test-display"]);return}
    guard let owner=window.owningApplication else{emit(["status":"no-test-owner"]);return}
    filter=SCContentFilter(display:display,including:[owner],exceptingWindows:[])
    config.width=display.width;config.height=display.height
   }else{filter=SCContentFilter(desktopIndependentWindow:window)}
   let image=try await SCScreenshotManager.captureImage(contentFilter:filter,configuration:config)
   guard let dest=CGImageDestinationCreateWithURL(URL(fileURLWithPath:args[2]) as CFURL,"public.png" as CFString,1,nil) else{emit(["status":"output-error"]);return}
   CGImageDestinationAddImage(dest,image,nil);guard CGImageDestinationFinalize(dest) else{emit(["status":"output-error"]);return}
   emit(["status":"captured","width":image.width,"height":image.height,"onlySyntheticTestWindow":true])
  }catch{emit(["status":"capture-failed"])}
 }
}
