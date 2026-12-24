#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <ImageIO/ImageIO.h>
#include <assert.h>

// No image/text clipboard access outside an exact user screenshot gesture.
typedef struct { double deadline; NSInteger baseline; BOOL armed; } Gate;
static Gate gate;
static CFMachPortRef tap;
static void emit(NSDictionary *value) {
    NSData *data = [NSJSONSerialization dataWithJSONObject:value options:0 error:nil];
    if (data) { fwrite(data.bytes, 1, data.length, stdout); fputc('\n', stdout); fflush(stdout); }
}
static void key(Gate *g, int code, CGEventFlags flags, double now, NSInteger count) {
    CGEventFlags relevant = flags & (kCGEventFlagMaskCommand|kCGEventFlagMaskShift|kCGEventFlagMaskControl|kCGEventFlagMaskAlternate);
    if (code == 20 && relevant == (kCGEventFlagMaskCommand|kCGEventFlagMaskShift)) {
        if (!g->armed) { g->armed=YES; g->deadline=now+3.0; g->baseline=count; }
    } else { g->armed=NO; }
}
static BOOL fresh(Gate *g, double now, NSInteger count, BOOL png) {
    if (!g->armed) return NO;
    if (now > g->deadline) { g->armed=NO; return NO; }
    return count != g->baseline && png;
}
static CGEventRef eventCallback(CGEventTapProxy proxy, CGEventType type, CGEventRef event, void *info) {
    if (type == kCGEventTapDisabledByTimeout || type == kCGEventTapDisabledByUserInput) {
        gate.armed=NO; if(tap) CGEventTapEnable(tap, true); return event;
    }
    if (type == kCGEventKeyDown && !CGEventGetIntegerValueField(event,kCGKeyboardEventAutorepeat)) {
        int code=(int)CGEventGetIntegerValueField(event,kCGKeyboardEventKeycode);
        CGEventFlags flags=CGEventGetFlags(event);
        CGEventFlags relevant=flags&(kCGEventFlagMaskCommand|kCGEventFlagMaskShift|kCGEventFlagMaskControl|kCGEventFlagMaskAlternate);
        NSInteger count=code==20 && relevant==(kCGEventFlagMaskCommand|kCGEventFlagMaskShift) ? NSPasteboard.generalPasteboard.changeCount : 0;
        key(&gate,code,flags,NSProcessInfo.processInfo.systemUptime,count);
    }
    return event; // listen-only: never consumes or synthesizes keys
}
int main(int argc, const char *argv[]) { @autoreleasepool {
    NSString *mode=argc>1 ? @(argv[1]) : @"";
    if ([mode isEqual:@"--self-test"]) {
        Gate g={0}; key(&g,20,kCGEventFlagMaskCommand|kCGEventFlagMaskShift,10,1);
        assert(!fresh(&g,10.1,1,YES)); assert(!fresh(&g,10.2,2,NO)); assert(fresh(&g,10.3,2,YES));
        assert(!fresh(&g,14,2,YES)); key(&g,20,kCGEventFlagMaskCommand|kCGEventFlagMaskShift,20,2);
        key(&g,53,0,20.1,2); assert(!fresh(&g,20.2,3,YES));
        key(&g,20,kCGEventFlagMaskCommand|kCGEventFlagMaskShift,30,3); key(&g,8,kCGEventFlagMaskCommand,30.1,3);
        assert(!fresh(&g,30.2,4,YES)); key(&g,20,kCGEventFlagMaskShift,40,4); assert(!g.armed);
        puts("PASS screenshot gate: fresh/old/non-image/timeout/Esc/ordinary-copy/exact-chord"); return 0;
    }
    if ([mode isEqual:@"--status"] || [mode isEqual:@"--request"]) {
        BOOL granted = [mode isEqual:@"--request"] ? CGRequestListenEventAccess() : CGPreflightListenEventAccess();
        emit(@{@"kind":@"permission",@"granted":@(granted)}); return 0;
    }
    if (![mode isEqual:@"--watch"]) return 2;
    if (!CGPreflightListenEventAccess()) { emit(@{@"kind":@"status",@"message":@"需要在系统设置 → 隐私与安全性 → 输入监控中允许 MeetingCopilot 截图服务，然后点击重新检查。"}); return 3; }
    tap=CGEventTapCreate(kCGSessionEventTap,kCGHeadInsertEventTap,kCGEventTapOptionListenOnly,CGEventMaskBit(kCGEventKeyDown),eventCallback,NULL);
    if (!tap) { emit(@{@"kind":@"status",@"message":@"无法观察截图键，请检查输入监控权限后重新检查。"}); return 4; }
    CFRunLoopSourceRef source=CFMachPortCreateRunLoopSource(NULL,tap,0);
    CFRunLoopAddSource(CFRunLoopGetCurrent(),source,kCFRunLoopCommonModes); CGEventTapEnable(tap,true);
    [NSTimer scheduledTimerWithTimeInterval:0.1 repeats:YES block:^(NSTimer *timer) { @autoreleasepool {
        if (!gate.armed) return;
        NSPasteboard *board=NSPasteboard.generalPasteboard;
        NSInteger count=board.changeCount;
        double now=NSProcessInfo.processInfo.systemUptime;
        if(now>gate.deadline){gate.armed=NO;emit(@{@"kind":@"status",@"message":@"未收到新截图。请确认 Command+Shift+3 已设置为复制到剪贴板（PNG）。"});return;}
        if (!fresh(&gate,now,count,[board.types containsObject:NSPasteboardTypePNG])) return;
        gate.armed=NO;
        NSData *png=[board dataForType:NSPasteboardTypePNG];
        if (board.changeCount!=count || !png.length || png.length>12*1024*1024) { emit(@{@"kind":@"status",@"message":@"截图已跳过：图片过大或剪贴板已变化。"}); return; }
        CGImageSourceRef image=CGImageSourceCreateWithData((__bridge CFDataRef)png,NULL);
        NSDictionary *props=image ? CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(image,0,NULL)) : nil;
        if(image) CFRelease(image);
        double width=[props[(__bridge NSString *)kCGImagePropertyPixelWidth] doubleValue], height=[props[(__bridge NSString *)kCGImagePropertyPixelHeight] doubleValue];
        if(width<1 || height<1 || width*height>40000000) { emit(@{@"kind":@"status",@"message":@"截图已跳过：图片尺寸超限。"}); return; }
        emit(@{@"kind":@"image",@"png":[png base64EncodedStringWithOptions:0]});
    }}];
    emit(@{@"kind":@"ready"}); CFRunLoopRun(); CFRelease(source); CFRelease(tap); return 0;
}}
