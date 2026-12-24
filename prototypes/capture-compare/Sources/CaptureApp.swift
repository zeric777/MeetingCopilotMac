import AppKit
import ScreenCaptureKit
import ImageIO
import UniformTypeIdentifiers
import Carbon
import Darwin

private let isTest = Bundle.main.bundleIdentifier?.hasSuffix(".Tests") == true
private let args = Set(CommandLine.arguments)
private let testMode = isTest && (args.contains("--smoke") || args.contains("--ui-test-focus") || args.contains("--shortcut-test"))

@MainActor final class CaptureDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    var panel: NSWindow!
    var fixture: NSWindow?
    var statusItem: NSStatusItem!
    let status = NSTextField(wrappingLabelWithString: "正在检查…")
    let captureStatus = NSTextField(wrappingLabelWithString: "尚未截图。成功后直接复制 PNG；MeetingCopilot 已运行时才自动问两家。")
    let imageView = NSImageView()
    let range = NSPopUpButton()
    let fixtureProtection = NSButton(checkboxWithTitle: "测试窗口设置保护标记",target:nil,action:nil)
    var hotKey: EventHotKeyRef?
    var handler: EventHandlerRef?
    var localKeyMonitor: Any?
    var hotkeyError: OSStatus = noErr
    var shortcut: Shortcut?
    var recording = false
    var shortcutNote = ""
    let heading = NSTextField(wrappingLabelWithString: "")
    let shortcutStatus = NSTextField(wrappingLabelWithString: "")
    lazy var recordButton = button("设置快捷键",#selector(toggleRecording))
    var captureItem: NSMenuItem?
    // Test runs never read or change the real preference.
    var testPreference: Data?
    var savedShortcut: Data? {
        get { testMode ? testPreference : UserDefaults.standard.data(forKey:"captureShortcut") }
        set { if testMode { testPreference=newValue } else { UserDefaults.standard.set(newValue,forKey:"captureShortcut") } }
    }
    var shortcutTriggers=0
    var observer: NSObjectProtocol?
    var timer: Timer?
    var child: Process?
    var childPipe: Pipe?
    var buffer = Data()
    var nativeReady = false
    var nativeEnabled = true
    var busy = false
    var lastExternal: pid_t?
    var lastTarget: (pid_t, UInt32)?
    var copied = 0
    var handoffPID: pid_t = 0
    var lastSummary: PixelSummary?
    var lastSource = ""
    var nativeMessage = "尚未允许输入监控"
    var root: URL {
        if testMode, let path=ProcessInfo.processInfo.environment["MC_CAPTURE_ROOT"] { return URL(fileURLWithPath:path) }
        return FileManager.default.urls(for:.applicationSupportDirectory,in:.userDomainMask)[0]
            .appendingPathComponent("MeetingCopilotMac/CaptureBridge",isDirectory:true)
    }
    var pasteboard: NSPasteboard {
        testMode ? NSPasteboard(name:NSPasteboard.Name("dev.meetingcopilot.capture-tests."+String(getpid()))) : .general
    }
    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        if let front=NSWorkspace.shared.frontmostApplication, front.processIdentifier != getpid() { lastExternal=front.processIdentifier }
        observer=NSWorkspace.shared.notificationCenter.addObserver(forName:NSWorkspace.didActivateApplicationNotification,object:nil,queue:.main){[weak self] n in
            guard let app=n.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication,app.processIdentifier != getpid(),app.bundleIdentifier != "dev.meetingcopilot.mac.port" else{return}
            Task { @MainActor in self?.lastExternal=app.processIdentifier }
        }
        buildPanel();buildMenu();installShortcutHandler();loadShortcut();checkPermissions()
        timer=Timer.scheduledTimer(withTimeInterval:1,repeats:true){[weak self] _ in Task{@MainActor in self?.heartbeat()}}
        heartbeat()
        if testMode && !args.contains("--shortcut-test") { showFixture() }
        if args.contains("--shortcut-test") {
            Task { @MainActor in await shortcutTest();NSApp.terminate(nil) }
        } else if args.contains("--smoke") {
            Task { @MainActor in await smoke();NSApp.terminate(nil) }
        } else { showPanel() }
    }
    func text(_ value:String)->NSTextField { NSTextField(wrappingLabelWithString:value) }
    func button(_ title:String,_ action:Selector)->NSButton { NSButton(title:title,target:self,action:action) }
    func buildPanel() {
        panel=NSWindow(contentRect:NSRect(x:0,y:0,width:720,height:660),styleMask:[.titled,.closable,.miniaturizable,.resizable],backing:.buffered,defer:false)
        panel.title="截图双答";panel.delegate=self;panel.center();panel.sharingType = .none
        let column=NSStackView();column.orientation = .vertical;column.alignment = .leading;column.spacing=12
        column.translatesAutoresizingMaskIntoConstraints=false
        panel.contentView!.addSubview(column)
        NSLayoutConstraint.activate([column.leadingAnchor.constraint(equalTo:panel.contentView!.leadingAnchor,constant:20),column.trailingAnchor.constraint(equalTo:panel.contentView!.trailingAnchor,constant:-20),column.topAnchor.constraint(equalTo:panel.contentView!.topAnchor,constant:20),column.bottomAnchor.constraint(equalTo:panel.contentView!.bottomAnchor,constant:-20)])
        heading.font = .boldSystemFont(ofSize:20);column.addArrangedSubview(heading)
        shortcutStatus.setAccessibilityLabel("截屏快捷键设置")
        let shortcutRow=NSStackView(views:[recordButton,shortcutStatus]);shortcutRow.spacing=8;column.addArrangedSubview(shortcutRow)
        column.addArrangedSubview(text("独立截图工具，不会启动 MeetingCopilot。助手未运行时只复制；已运行时自动问两家。关闭面板仍在后台，完全退出工具后快捷键失效。"))
        range.addItems(withTitles:["当前前台窗口（默认）","鼠标所在的整个屏幕"])
        range.setAccessibilityLabel("截图范围")
        range.target=self;range.action=#selector(rangeChanged)
        let row=NSStackView(views:[range,button("截图并复制",#selector(captureClicked)),button("隐藏面板",#selector(hidePanel))]);row.spacing=8
        column.addArrangedSubview(row)
        status.setAccessibilityLabel("快捷键与权限状态");column.addArrangedSubview(status)
        let permissions=NSStackView(views:[button("允许屏幕录制",#selector(requestScreen)),button("允许观察苹果截图键",#selector(requestInput)),button("重新检查",#selector(recheck))]);permissions.spacing=8
        column.addArrangedSubview(permissions)
        column.addArrangedSubview(text("苹果原生 Command＋Shift＋3 沿用你设置的复制方式。只在该按键后短时读取新 PNG；原生开关沿用 MeetingCopilot 设置。两种入口都只发送本张截图＋固定提示，不附带资料。"))
        captureStatus.setAccessibilityLabel("截图结果");column.addArrangedSubview(captureStatus)
        imageView.imageScaling = .scaleProportionallyUpOrDown;imageView.setAccessibilityLabel("最近一次截图本机预览")
        imageView.wantsLayer=true;imageView.layer?.backgroundColor=NSColor.controlBackgroundColor.cgColor
        column.addArrangedSubview(imageView);imageView.heightAnchor.constraint(greaterThanOrEqualToConstant:160).isActive=true
        imageView.widthAnchor.constraint(equalTo:column.widthAnchor).isActive=true
        let bottom=NSStackView(views:[button("打开合成测试窗口",#selector(openFixture)),button("退出截图工具",#selector(quit))]);bottom.spacing=8;column.addArrangedSubview(bottom)
        column.addArrangedSubview(text("不保证突破受保护内容。最近图片仅在内存/剪贴板；交接票据为私有临时文件，受理或超时即清理。"))
    }
    func buildMenu() {
        statusItem=NSStatusBar.system.statusItem(withLength:NSStatusItem.variableLength)
        statusItem.button?.image=NSImage(systemSymbolName:"camera.viewfinder",accessibilityDescription:"截图双答")
        let menu=NSMenu()
        for (title,action) in [("打开截图工具",#selector(showPanel)),("截图并复制",#selector(captureClicked)),("重新检查权限",#selector(recheck)),("退出截图工具",#selector(quit))] {
            let item=NSMenuItem(title:title,action:action,keyEquivalent:"");item.target=self;menu.addItem(item)
            if action==#selector(captureClicked) { captureItem=item }
        }
        statusItem.menu=menu
    }
    func installShortcutHandler() {
        var spec=EventTypeSpec(eventClass:OSType(kEventClassKeyboard),eventKind:UInt32(kEventHotKeyPressed))
        let callback:EventHandlerUPP = {_,_,data in
            guard let data=data else{return OSStatus(eventNotHandledErr)}
            Task{@MainActor in Unmanaged<CaptureDelegate>.fromOpaque(data).takeUnretainedValue().triggerShortcut()}
            return noErr
        }
        let result=InstallEventHandler(GetApplicationEventTarget(),callback,1,&spec,Unmanaged.passUnretained(self).toOpaque(),&handler)
        guard result==noErr else{nativeMessage="无法安装快捷键处理器（\(result)）";return}
        // App-targeted keyboard events do not always pass through the global Carbon dispatcher.
        localKeyMonitor=NSEvent.addLocalMonitorForEvents(matching:.keyDown){[weak self] event in
            guard let self=self else{return event}
            if self.recording { self.record(event);return nil }
            if self.hotKey != nil,!event.isARepeat,self.shortcut?.matches(keyCode:event.keyCode,modifiers:self.carbonModifiers(event))==true {
                self.triggerShortcut();return nil
            }
            return event
        }
    }
    func carbonModifiers(_ event:NSEvent)->UInt32 {
        [(NSEvent.ModifierFlags.command,Shortcut.command),(.shift,Shortcut.shift),(.option,Shortcut.option),(.control,Shortcut.control)]
            .reduce(0){event.modifierFlags.contains($1.0) ? $0 | $1.1 : $0}
    }
    /// Enabled macOS shortcuts, so a taken combination is refused instead of silently never firing.
    func systemShortcuts()->[(UInt16,UInt32)] {
        var found:Unmanaged<CFArray>?
        guard CopySymbolicHotKeys(&found)==noErr,let rows=found?.takeRetainedValue() as? [[String:Any]] else{return []}
        return rows.compactMap{row in
            guard row[kHISymbolicHotKeyEnabled as String] as? Bool==true,let code=row[kHISymbolicHotKeyCode as String] as? Int,
                  let mods=row[kHISymbolicHotKeyModifiers as String] as? Int,(0..<0xFFFF).contains(code) else{return nil}
            return (UInt16(code),UInt32(truncatingIfNeeded:mods) & (Shortcut.command|Shortcut.shift|Shortcut.option|Shortcut.control))
        }
    }
    func registerHotKey(_ value:Shortcut)->Bool {
        unregisterHotKey()
        let key=EventHotKeyID(signature:0x4D435343,id:2)
        hotkeyError=RegisterEventHotKey(UInt32(value.keyCode),value.modifiers,key,GetApplicationEventTarget(),OptionBits(kEventHotKeyExclusive),&hotKey)
        if hotkeyError != noErr { hotKey=nil }
        return hotkeyError==noErr
    }
    func unregisterHotKey(){if let k=hotKey{UnregisterEventHotKey(k)};hotKey=nil}
    func loadShortcut() {
        // The capture smoke needs one registered key; it never touches the saved preference.
        if testMode && !args.contains("--shortcut-test") { shortcut=Shortcut(keyCode:80,modifiers:Shortcut.control|Shortcut.option|Shortcut.shift,typed:nil) }
        else if let data=savedShortcut { shortcut=try? JSONDecoder().decode(Shortcut.self,from:data) }
        if let value=shortcut,!registerHotKey(value) { shortcutNote="\(value.label) 被其他程序占用，请换一组。" }
        refreshShortcut()
    }
    @objc func toggleRecording(){if recording{cancelRecording()}else{startRecording()}}
    func startRecording() {
        // Release the current key first so that pressing it again can be recorded.
        unregisterHotKey();recording=true;shortcutNote="";refreshShortcut();refreshStatus()
    }
    func cancelRecording(_ note:String="") {
        guard recording else{return}
        recording=false;shortcutNote=note
        if let value=shortcut,!registerHotKey(value) { shortcutNote="\(value.label) 被其他程序占用，请换一组。" }
        refreshShortcut();refreshStatus()
    }
    func record(_ event:NSEvent) {
        guard !event.isARepeat else{return}
        let modifiers=carbonModifiers(event)
        if event.keyCode==UInt16(kVK_Escape) && modifiers==0 { cancelRecording("已取消，没有改动。");return }
        let value=Shortcut(keyCode:event.keyCode,modifiers:modifiers,typed:event.characters(byApplyingModifiers:[]))
        if let reason=value.rejection(systemShortcuts:systemShortcuts()) { shortcutNote=reason;refreshShortcut();return }
        guard registerHotKey(value) else { shortcutNote="\(value.label) 已被其他程序占用，请换一组。";refreshShortcut();return }
        guard let data=try? JSONEncoder().encode(value) else{return}
        savedShortcut=data
        shortcut=value;recording=false;shortcutNote="已保存，现在就能用。";refreshShortcut();refreshStatus()
    }
    func refreshShortcut() {
        let name=shortcut?.label
        heading.stringValue=name.map{"\($0)：截图 → 复制（助手打开时自动回答）"} ?? "第一次使用：先设置你自己的一键截屏快捷键"
        recordButton.title=recording ? "取消" : name==nil ? "设置快捷键" : "更改快捷键"
        let prompt=recording ? "请按下你想用的组合键，例如 Control＋2。按 Esc 取消；按了没反应说明已被占用，请换一组。"
            : name==nil ? "点左边的按钮，再按一组你喜欢的键。" : "当前：\(name!)"
        shortcutStatus.stringValue=[prompt,shortcutNote].filter{!$0.isEmpty}.joined(separator:"\n")
        shortcutStatus.textColor=recording ? .controlAccentColor : .labelColor
        captureItem?.title=name.map{"截图并复制（\($0)）"} ?? "截图并复制"
    }
    func windowDidResignKey(_ notification:Notification){if (notification.object as? NSWindow)===panel{cancelRecording("窗口切走了，已取消设置。")}}
    func triggerShortcut(){guard !recording else{return};shortcutTriggers+=1;if !(testMode && args.contains("--shortcut-test")){beginCapture()}}
    @objc func showPanel(){NSApp.activate(ignoringOtherApps:true);panel.makeKeyAndOrderFront(nil)}
    @objc func hidePanel(){panel.orderOut(nil)}
    @objc func quit(){NSApp.terminate(nil)}
    @objc func rangeChanged(){captureStatus.stringValue=range.indexOfSelectedItem==1 ? "整屏模式会包含鼠标所在显示器的其他可见内容。按截屏快捷键才会截图。" : "窗口模式只截当前前台窗口。请先切到目标 App，再按截屏快捷键。"}
    @objc func captureClicked(){beginCapture()}
    @objc func recheck(){checkPermissions();heartbeat()}
    @objc func requestScreen(){
        _=CGRequestScreenCaptureAccess()
        NSWorkspace.shared.open(URL(string:"x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")!)
        checkPermissions()
    }
    @objc func requestInput(){
        _=CGRequestListenEventAccess()
        NSWorkspace.shared.open(URL(string:"x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent")!)
        checkPermissions()
    }
    func checkPermissions(){
        stopNative()
        if nativeEnabled && CGPreflightListenEventAccess() && !testMode { startNative() }
        refreshStatus()
    }
    func refreshStatus(){
        let key=recording ? "快捷键：正在设置" : shortcut==nil ? "快捷键：未设置" : hotKey != nil ? "快捷键：\(shortcut!.label) 已生效" : "快捷键：\(shortcut!.label) 未生效（错误 \(hotkeyError)），请更改"
        status.stringValue="\(key) · 屏幕录制：\(CGPreflightScreenCaptureAccess() ? "已允许" : "待允许")\n苹果截图：\(nativeEnabled ? (nativeReady ? "已就绪" : nativeMessage) : "已在 MeetingCopilot 设置关闭")"
        audit()
    }
    func ensureRoot() throws {
        try FileManager.default.createDirectory(at:root,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
        let a=try FileManager.default.attributesOfItem(atPath:root.path)
        guard a[.type] as? FileAttributeType == .typeDirectory,
              (a[.ownerAccountID] as? NSNumber)?.uint32Value==getuid(),
              ((a[.posixPermissions] as? NSNumber)?.intValue ?? 0)&0o077==0 else{throw CaptureFailure.unavailable}
    }
    func privateWrite(_ data:Data,to url:URL) throws {
        try ensureRoot()
        let temp=root.appendingPathComponent(UUID().uuidString+".tmp")
        defer{try? FileManager.default.removeItem(at:temp)}
        let fd=open(temp.path,O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW,0o600)
        guard fd>=0 else{throw CaptureFailure.unavailable}
        let file=FileHandle(fileDescriptor:fd,closeOnDealloc:true)
        try file.write(contentsOf:data);try file.close()
        // Publish only after mode and body are final; the receiver must never see a partial ticket.
        guard rename(temp.path,url.path)==0 else{throw CaptureFailure.unavailable}
    }
    func heartbeat(){
        do{
            try ensureRoot()
            let control=root.appendingPathComponent("control.json")
            if let v=try? secureJSON(control,max:2048),let enabled=v["nativeEnabled"] as? Bool,enabled != nativeEnabled {
                nativeEnabled=enabled;checkPermissions()
            }
            let data=try JSONSerialization.data(withJSONObject:["version":1,"nativeReady":nativeReady,"at":Date().timeIntervalSince1970*1000])
            try privateWrite(data,to:root.appendingPathComponent("status.json"))
            // Only expired UUID tickets/receipts owned by this app scope are removed.
            for url in try FileManager.default.contentsOfDirectory(at:root,includingPropertiesForKeys:nil) where ["mccapture","receipt"].contains(url.pathExtension) && UUID(uuidString:url.deletingPathExtension().lastPathComponent) != nil {
                if let a=try? FileManager.default.attributesOfItem(atPath:url.path),a[.type] as? FileAttributeType == .typeRegular,
                   (a[.ownerAccountID] as? NSNumber)?.uint32Value==getuid(),let date=a[.modificationDate] as? Date,Date().timeIntervalSince(date)>120 {try? FileManager.default.removeItem(at:url)}
            }
        }catch{captureStatus.stringValue="私有截图交接目录不可用，未发送。"}
        refreshStatus()
    }
    func secureJSON(_ url:URL,max:Int) throws->[String:Any] {
        let fd=open(url.path,O_RDONLY|O_NOFOLLOW);guard fd>=0 else{throw CaptureFailure.unavailable};defer{close(fd)}
        var st=stat();guard fstat(fd,&st)==0,st.st_uid==getuid(),(st.st_mode&0o077)==0,(st.st_mode&S_IFMT)==S_IFREG,st.st_size<=max else{throw CaptureFailure.unavailable}
        let handle=FileHandle(fileDescriptor:fd,closeOnDealloc:false)
        let data=handle.readDataToEndOfFile();guard let value=try JSONSerialization.jsonObject(with:data) as? [String:Any] else{throw CaptureFailure.unavailable};return value
    }
    func beginCapture(){
        guard !busy else{captureStatus.stringValue=CaptureFailure.busy.localizedDescription;return}
        guard CGPreflightScreenCaptureAccess() else{captureStatus.stringValue=CaptureFailure.permission.localizedDescription;showPanel();return}
        let source=range.indexOfSelectedItem==1 ? "sck-display" : "sck-window"
        let receiver=runningReceiver()
        busy=true;captureStatus.stringValue="正在截图…"
        Task{@MainActor in
            defer{busy=false;audit()}
            do{
                let start=Date();let image=try await capture(source:source)
                guard Date().timeIntervalSince(start)<15 else{throw CaptureFailure.unavailable}
                let png=try pngData(image)
                guard png.count<=12*1024*1024 else{throw CaptureFailure.tooLarge}
                try copyCaptured({png},write:{data in
                    let item=NSPasteboardItem();guard item.setData(data,forType:.png) else{return false}
                    self.pasteboard.clearContents();return self.pasteboard.writeObjects([item])
                })
                copied+=1;lastSummary=CaptureRules.summary(image);lastSource=source
                imageView.image=NSImage(cgImage:image,size:NSSize(width:image.width,height:image.height))
                captureStatus.stringValue="已复制 \(image.width)×\(image.height) PNG，正在检查助手状态…"+(lastSummary?.emptyLooking==true ? "（画面接近全黑/透明，不能据此确认限制原因）" : "")
                await handoff(png,source:source,receiver:receiver)
            }catch{captureStatus.stringValue=error.localizedDescription;showPanel()}
        }
    }
    func capture(source:String) async throws->CGImage {
        let inventory=try await SCShareableContent.excludingDesktopWindows(true,onScreenWindowsOnly:true)
        let config=SCStreamConfiguration();config.showsCursor=false;config.scalesToFit=false
        let filter:SCContentFilter
        if source=="sck-display" {
            guard !testMode else{throw CaptureFailure.noTarget}
            guard let mouse=CGEvent(source:nil)?.location,
                  let id=CaptureRules.display(at:mouse,frames:inventory.displays.map{($0.displayID,$0.frame)}),
                  let display=inventory.displays.first(where:{$0.displayID==id}) else{throw CaptureFailure.noTarget}
            let excluded=inventory.applications.filter{$0.processID==getpid() || $0.bundleIdentifier=="dev.meetingcopilot.mac.port"}
            filter=SCContentFilter(display:display,excludingApplications:excluded,exceptingWindows:[])
            let size=try CaptureRules.dimensions(width:filter.contentRect.width,height:filter.contentRect.height,scale:Double(filter.pointPixelScale))
            config.width=size.0;config.height=size.1
        }else{
            var owner=NSWorkspace.shared.frontmostApplication?.processIdentifier
            var exact:UInt32?
            if let f=fixture,f.isKeyWindow {owner=getpid();exact=UInt32(f.windowNumber)}
            else if owner==getpid() || NSWorkspace.shared.frontmostApplication?.bundleIdentifier=="dev.meetingcopilot.mac.port" {if let previous=lastTarget{owner=previous.0;exact=previous.1}else{owner=lastExternal}}
            if testMode {guard let f=fixture else{throw CaptureFailure.noTarget};owner=getpid();exact=UInt32(f.windowNumber)}
            guard let pid=owner else{throw CaptureFailure.noTarget}
            let raw=CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],kCGNullWindowID) as? [[String:Any]] ?? []
            let ordered=raw.compactMap{v->WindowRecord? in
                guard let n=v[kCGWindowNumber as String] as? NSNumber,let p=v[kCGWindowOwnerPID as String] as? NSNumber,
                      let b=v[kCGWindowBounds as String] as? [String:Any],let rect=CGRect(dictionaryRepresentation:b as CFDictionary) else{return nil}
                return WindowRecord(id:n.uint32Value,owner:p.int32Value,layer:(v[kCGWindowLayer as String] as? NSNumber)?.intValue ?? -1,width:rect.width,height:rect.height)
            }
            guard let id=CaptureRules.target(owner:pid,ordered:ordered,available:Set(inventory.windows.map{$0.windowID}),exact:exact),
                  let window=inventory.windows.first(where:{$0.windowID==id}) else{throw CaptureFailure.noTarget}
            lastTarget=(pid,id);filter=SCContentFilter(desktopIndependentWindow:window)
            let size=try CaptureRules.dimensions(width:filter.contentRect.width,height:filter.contentRect.height,scale:Double(filter.pointPixelScale))
            config.width=size.0;config.height=size.1
        }
        return try await SCScreenshotManager.captureImage(contentFilter:filter,configuration:config)
    }
    func pngData(_ image:CGImage)throws->Data {
        let out=NSMutableData()
        guard let dest=CGImageDestinationCreateWithData(out,UTType.png.identifier as CFString,1,nil) else{throw CaptureFailure.unavailable}
        CGImageDestinationAddImage(dest,image,nil);guard CGImageDestinationFinalize(dest) else{throw CaptureFailure.unavailable};return out as Data
    }
    /// Metadata lookup only. No launch, activation or screenshot of the receiver.
    func runningReceiver()->NSRunningApplication? {
        let matches:[NSRunningApplication]
        if testMode {
            guard let path=ProcessInfo.processInfo.environment["MC_CAPTURE_APP"],path.hasSuffix(".Tests.app") else{return nil}
            let target=URL(fileURLWithPath:path).resolvingSymlinksInPath().standardizedFileURL
            matches=NSWorkspace.shared.runningApplications.filter{!$0.isTerminated && $0.bundleURL?.resolvingSymlinksInPath().standardizedFileURL==target}
        } else {
            // By identifier, so both apps work from any folder.
            matches=NSRunningApplication.runningApplications(withBundleIdentifier:"dev.meetingcopilot.mac.port").filter{!$0.isTerminated}
        }
        return matches.count==1 ? matches[0] : nil
    }
    func handoff(_ png:Data,source:String,receiver:NSRunningApplication?) async {
        if testMode && !args.contains("--test-handoff") {captureStatus.stringValue="已复制到隔离测试剪贴板；未启动正式 App 或模型。";audit();return}
        handoffPID=0
        // Snapshot was taken at the capture gesture. Opening the assistant later never queues this image.
        guard let targetApp=receiver,!targetApp.isTerminated else{
            captureStatus.stringValue="已复制；MeetingCopilot 未运行，本图不发送，也不会稍后补发。";audit();return
        }
        handoffPID=targetApp.processIdentifier
        let id=testMode && args.contains("--test-handoff") ? "11111111-1111-4111-8111-111111111111" : UUID().uuidString.lowercased()
        let ticket=root.appendingPathComponent(id+".mccapture"),receipt=root.appendingPathComponent(id+".receipt")
        do{
            let body:[String:Any]=["version":1,"id":id,"recipientPID":handoffPID,"source":source,"createdAt":Date().timeIntervalSince1970*1000,"png":png.base64EncodedString()]
            try privateWrite(JSONSerialization.data(withJSONObject:body),to:ticket)
            let deadline=Date().addingTimeInterval(45)
            while Date()<deadline {
                if let v=try? secureJSON(receipt,max:2048),v["id"] as? String==id {
                    try? FileManager.default.removeItem(at:receipt)
                    captureStatus.stringValue=v["status"] as? String=="accepted" ? "截图已复制；MeetingCopilot 已受理，请在主窗口查看两家结果。" : "截图已复制，但主程序拒绝了交接；未自动重试。"
                    try? FileManager.default.removeItem(at:ticket);audit();return
                }
                if targetApp.isTerminated {
                    try? FileManager.default.removeItem(at:ticket)
                    captureStatus.stringValue="截图已复制；MeetingCopilot 已退出，本图不补发。";audit();return
                }
                try await Task.sleep(nanoseconds:200_000_000)
            }
            try? FileManager.default.removeItem(at:ticket)
            captureStatus.stringValue="截图已复制，主程序未及时受理；已清理票据，不会自动重发。"
        }catch{
            try? FileManager.default.removeItem(at:ticket)
            captureStatus.stringValue="截图已复制，但无法交接 MeetingCopilot；不会启动或自动重试。"
        }
        audit()
    }
    func startNative(){
        guard child==nil else{return}
        let executable=Bundle.main.bundleURL.appendingPathComponent("Contents/Resources/ScreenshotBridge")
        let process=Process(),pipe=Pipe();process.executableURL=executable;process.arguments=["--watch"];process.standardOutput=pipe;process.standardError=FileHandle.nullDevice
        child=process;childPipe=pipe;buffer=Data()
        pipe.fileHandleForReading.readabilityHandler={[weak self,weak process] h in
            let data=h.availableData
            Task{@MainActor in guard let self=self,let p=process,self.child===p else{return};if data.isEmpty{self.stopNative();return};self.consumeNative(data)}
        }
        process.terminationHandler={[weak self] p in Task{@MainActor in if self?.child===p{self?.stopNative();self?.nativeMessage="截图观察进程已退出，请重新检查";self?.heartbeat()}}}
        do{try process.run()}catch{stopNative();nativeMessage="无法启动苹果截图观察服务"}
    }
    func stopNative(){
        nativeReady=false;childPipe?.fileHandleForReading.readabilityHandler=nil
        let previous=child;child=nil;childPipe=nil;if previous?.isRunning==true{previous?.terminate()}
    }
    func consumeNative(_ data:Data){
        buffer.append(data);guard buffer.count<=18*1024*1024 else{stopNative();return}
        while let newline=buffer.firstIndex(of:10){let line=buffer[..<newline];buffer.removeSubrange(...newline)
            guard let v=(try? JSONSerialization.jsonObject(with:line)) as? [String:Any] else{stopNative();return}
            switch v["kind"] as? String {
            case "ready":nativeReady=true;nativeMessage="已就绪";heartbeat()
            case "status":nativeMessage=String((v["message"] as? String ?? "状态异常").prefix(180));refreshStatus()
            case "image":
                guard nativeEnabled,!busy,let b64=v["png"] as? String,let png=Data(base64Encoded:b64),png.count<=12*1024*1024,
                      let image=NSImage(data:png) else{captureStatus.stringValue="截图已复制，当前忙碌或图片无效，本图未发送。";return}
                let receiver=runningReceiver()
                busy=true;lastSource="apple-native";imageView.image=image
                Task{@MainActor in defer{busy=false};await handoff(png,source:"apple-native",receiver:receiver)}
            default:break
            }
        }
    }
    @objc func openFixture(){showFixture()}
    func showFixture(){
        if fixture==nil {
            let f=NSWindow(contentRect:NSRect(x:120,y:160,width:540,height:300),styleMask:[.titled,.closable],backing:.buffered,defer:false)
            f.title="合成截图对照 · 无私人资料";f.isReleasedWhenClosed=false
            f.contentView!.wantsLayer=true;f.contentView!.layer?.backgroundColor=NSColor(calibratedRed:0.1,green:0.4,blue:0.8,alpha:1).cgColor
            let col=NSStackView();col.orientation = .vertical;col.spacing=24;col.translatesAutoresizingMaskIntoConstraints=false
            let title=text("截图对照 ABC 123\n这是虚构测试内容，不包含私人资料。")
            title.textColor = .white;title.font = .boldSystemFont(ofSize:25)
            fixtureProtection.target=self;fixtureProtection.action=#selector(fixtureChanged)
            col.addArrangedSubview(title);col.addArrangedSubview(fixtureProtection);f.contentView!.addSubview(col)
            NSLayoutConstraint.activate([col.centerXAnchor.constraint(equalTo:f.contentView!.centerXAnchor),col.centerYAnchor.constraint(equalTo:f.contentView!.centerYAnchor)])
            fixture=f
        }
        NSApp.activate(ignoringOtherApps:true);fixture!.makeKeyAndOrderFront(nil);lastTarget=(getpid(),UInt32(fixture!.windowNumber))
    }
    @objc func fixtureChanged(){fixture?.sharingType=fixtureProtection.state == .on ? .none : .readOnly;audit()}
    func audit(){
        guard testMode else{return}
        var v:[String:Any]=["synthetic":true,"hotkeyRegistered":hotKey != nil,"hotkeyError":hotkeyError,"shortcutTriggers":shortcutTriggers,"copied":copied,"source":lastSource,"screenAllowed":CGPreflightScreenCaptureAccess(),"nativeReady":nativeReady,"busy":busy,"status":captureStatus.stringValue,"protected":fixtureProtection.state == .on,"realModelRequests":0,"pid":getpid(),"handoffPID":handoffPID]
        if let summary=lastSummary,let data=try? JSONEncoder().encode(summary),let dict=try? JSONSerialization.jsonObject(with:data){v["image"]=dict}
        if let data=try? JSONSerialization.data(withJSONObject:v,options:[.sortedKeys]){try? privateWrite(data,to:root.appendingPathComponent("ui-state.json"))}
    }
    func nativeFixtureComparison() -> [String:Any] {
        // Never captures any app except this process's synthetic fixture.
        guard testMode,let f=fixture else{return ["refused":true]}
        let directory=root.appendingPathComponent("native-fixture-"+UUID().uuidString,isDirectory:true)
        do{
            try FileManager.default.createDirectory(at:directory,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
            defer{try? FileManager.default.removeItem(at:directory)}
            let file=directory.appendingPathComponent("synthetic.png")
            let process=Process();process.executableURL=URL(fileURLWithPath:"/usr/sbin/screencapture")
            process.arguments=["-x","-o","-l",String(f.windowNumber),file.path];process.standardOutput=FileHandle.nullDevice;process.standardError=FileHandle.nullDevice
            try process.run();process.waitUntilExit()
            var result:[String:Any]=["exit":process.terminationStatus]
            if let data=try? Data(contentsOf:file),let source=CGImageSourceCreateWithData(data as CFData,nil),let image=CGImageSourceCreateImageAtIndex(source,0,nil){result["image"]=try JSONSerialization.jsonObject(with:JSONEncoder().encode(CaptureRules.summary(image)))}
            return result
        }catch{return ["failed":true]}
    }
    func smoke() async {
        var checks:[String:Any]=["synthetic":true,"hotkey":hotKey != nil,"screenAllowed":CGPreflightScreenCaptureAccess(),"realModelRequests":0]
        if CGPreflightScreenCaptureAccess(){
            do{
                fixtureProtection.state = .off;fixtureChanged();try await Task.sleep(nanoseconds:250_000_000)
                let control=try await capture(source:"sck-window");checks["unprotected"]=try JSONSerialization.jsonObject(with:JSONEncoder().encode(CaptureRules.summary(control)))
                checks["nativeUnprotected"]=nativeFixtureComparison()
                fixtureProtection.state = .on;fixtureChanged();try await Task.sleep(nanoseconds:250_000_000)
                let protected=try await capture(source:"sck-window");checks["protected"]=try JSONSerialization.jsonObject(with:JSONEncoder().encode(CaptureRules.summary(protected)))
                checks["nativeProtected"]=nativeFixtureComparison()
                // Test only the private pasteboard, never the user's clipboard.
                let png=try pngData(control);try copyCaptured({png},write:{data in self.pasteboard.clearContents();return self.pasteboard.setData(data,forType:.png)})
                checks["privateClipboardPNG"]=pasteboard.data(forType:.png)==png
                if args.contains("--test-handoff"){await handoff(png,source:"sck-window",receiver:runningReceiver());checks["handoffStatus"]=captureStatus.stringValue;checks["handoffPID"]=handoffPID}
            }catch{checks["captureError"]=error.localizedDescription}
        }
        if let data=try? JSONSerialization.data(withJSONObject:checks,options:[.sortedKeys]){try? privateWrite(data,to:root.appendingPathComponent("smoke.json"));print(String(data:data,encoding:.utf8)!)}
    }
    /// Drives the real recording path with synthetic key events. No capture, permission or saved preference is used.
    func shortcutTest() async {
        var checks:[String:Any]=["synthetic":true]
        // Posted events pass through the same key monitor as the user's keys.
        func press(_ code:Int,_ flags:NSEvent.ModifierFlags,_ typed:String) async {
            NSApp.postEvent(NSEvent.keyEvent(with:.keyDown,location:.zero,modifierFlags:flags,timestamp:0,windowNumber:panel.windowNumber,context:nil,characters:typed,charactersIgnoringModifiers:typed,isARepeat:false,keyCode:UInt16(code))!,atStart:false)
            try? await Task.sleep(nanoseconds:120_000_000)
        }
        func save(_ name:String) {
            guard let view=panel.contentView else{return};view.layoutSubtreeIfNeeded()
            guard let bitmap=view.bitmapImageRepForCachingDisplay(in:view.bounds) else{return}
            view.cacheDisplay(in:view.bounds,to:bitmap)
            if let png=bitmap.representation(using:.png,properties:[:]){try? privateWrite(png,to:root.appendingPathComponent(name+".png"))}
        }
        checks["firstRunUnbound"]=shortcut==nil && hotKey==nil && heading.stringValue.contains("第一次使用");save("first-run")
        startRecording();save("recording")
        await press(kVK_ANSI_K,[],"k");checks["plainKeyRefused"]=recording && shortcut==nil && hotKey==nil
        await press(kVK_ANSI_C,.command,"c");checks["commandCRefused"]=recording && shortcut==nil && hotKey==nil
        await press(kVK_Escape,[],"\u{1b}");checks["escapeCancels"]=(!recording) && shortcut==nil && hotKey==nil
        startRecording();await press(kVK_ANSI_K,[.control,.option,.shift],"k")
        let first=shortcut;checks["bound"]=(!recording) && hotKey != nil && first?.label=="Control＋Option＋Shift＋K";save("bound")
        checks["menuUpdated"]=captureItem?.title.contains("Control＋Option＋Shift＋K")==true
        // Same steps as the next launch.
        unregisterHotKey();shortcut=nil;loadShortcut();checks["keptAfterRestart"]=shortcut==first && hotKey != nil
        // Another program already owns the new key: keep the old one working.
        var other:EventHotKeyRef?
        let taken=RegisterEventHotKey(UInt32(kVK_ANSI_J),UInt32(controlKey|optionKey|shiftKey),EventHotKeyID(signature:0x54455354,id:9),GetApplicationEventTarget(),OptionBits(kEventHotKeyExclusive),&other)
        startRecording();await press(kVK_ANSI_J,[.control,.option,.shift],"j")
        checks["takenRefused"]=taken==noErr && recording && hotKey==nil && shortcutNote.contains("占用")
        cancelRecording();checks["oldKeyRestored"]=shortcut==first && hotKey != nil
        if let k=other{UnregisterEventHotKey(k)}
        startRecording();await press(kVK_ANSI_J,[.control,.option,.shift],"j");checks["rebound"]=shortcut?.label=="Control＋Option＋Shift＋J" && hotKey != nil
        await press(kVK_ANSI_K,[.control,.option,.shift],"k");checks["oldKeyIgnored"]=shortcutTriggers==0
        await press(kVK_ANSI_J,[.control,.option,.shift],"j");checks["newKeyTriggers"]=shortcutTriggers==1
        checks["systemShortcutsRead"]=(!systemShortcuts().isEmpty)
        checks["noCapture"]=copied==0 && !busy
        if let data=try? JSONSerialization.data(withJSONObject:checks,options:[.sortedKeys]){try? privateWrite(data,to:root.appendingPathComponent("shortcut.json"))}
    }
    func windowShouldClose(_ sender:NSWindow)->Bool{sender.orderOut(nil);return false}
    func applicationShouldHandleReopen(_ sender:NSApplication,hasVisibleWindows flag:Bool)->Bool{showPanel();return true}
    func applicationWillTerminate(_ notification:Notification){
        stopNative();timer?.invalidate();if let monitor=localKeyMonitor{NSEvent.removeMonitor(monitor)};unregisterHotKey();if let h=handler{RemoveEventHandler(h)}
        if let o=observer{NSWorkspace.shared.notificationCenter.removeObserver(o)}
        if !testMode{try? FileManager.default.removeItem(at:root.appendingPathComponent("status.json"))}
    }
}

@main struct CaptureMain {
    @MainActor static func main(){
        if isTest && !testMode{return}
        let app=NSApplication.shared
        let delegate=CaptureDelegate();app.delegate=delegate
        withExtendedLifetime(delegate){app.run()}
    }
}
