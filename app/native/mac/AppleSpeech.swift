import Foundation
import Speech
import AVFoundation
import ScreenCaptureKit
import CoreMedia

let outputLock = NSLock()
func send(_ object: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: object) else { return }
    outputLock.withLock { FileHandle.standardOutput.write(data + Data([10])) }
}
func report(_ message: String, fatal: Bool = true) { send(["kind":"error", "message":message, "fatal":fatal]) }

struct Candidate {
    var text = ""
    var confidence: Float = 0
    var done = false
    var valid = true
}
func pick(_ zh: Candidate?, _ en: Candidate?, preferred: String? = nil) -> (String, String) {
    let z = zh?.valid == true ? zh?.text ?? "" : ""
    let e = en?.valid == true ? en?.text ?? "" : ""
    if z.isEmpty { return (e, "en") }
    if e.isEmpty { return (z, "zh") }
    let cjk = z.unicodeScalars.filter { (0x3400...0x9fff).contains($0.value) }.count
    if cjk == 0 { return (e, "en") }
    // At a bounded finalization timeout, a completed result beats an unfinished partial.
    if zh?.done == true && en?.done == false { return (z,"zh") }
    if en?.done == true && zh?.done == false { return (e,"en") }
    let difference = (zh?.confidence ?? 0) - (en?.confidence ?? 0)
    if abs(difference) > 0.08 { return difference > 0 ? (z,"zh") : (e,"en") }
    // Confidence values across recognizers are not calibrated probabilities.
    // Apply a small history preference only for a short ambiguous Chinese guess.
    if preferred == "en", cjk < 3, (en?.confidence ?? 0) >= 0.5 { return (e,"en") }
    return (z,"zh")
}

// Speech is recognized while audio arrives. Only the remaining work after
// endAudio is finalization time; total user latency starts at the last voice.
func finalTimings(start: Double, lastVoice: Double, closed: Double, finished: Double) -> [String:Double] {
    return ["speechStartTs":start,"speechEndTs":lastVoice,"vadCloseTs":closed,"inferStartTs":closed,"inferEndTs":finished]
}

final class Utterance {
    let id: Int
    let speaker: String
    let started: Double
    var ended: Double
    var closedAt: Double?
    var frames = 0
    var candidates: [String:Candidate] = [:]
    var requests: [String:SFSpeechAudioBufferRecognitionRequest] = [:]
    var tasks: [SFSpeechRecognitionTask] = []
    var finishing = false
    var delivered = false
    var timer: Timer?
    init(id: Int, speaker: String, timestamp: Double) { self.id=id; self.speaker=speaker; started=timestamp; ended=timestamp }
    func cancel() { timer?.invalidate(); tasks.forEach { $0.cancel() }; tasks=[]; requests=[:] }
}

final class SpeechRuntime {
    var language = "auto"
    private var recognizers: [String:SFSpeechRecognizer] = [:]
    private var current: [String:Utterance] = [:]
    private var pending: [Int:Utterance] = [:]
    private var preroll: [String:Data] = [:]
    private var silence: [String:Int] = [:]
    private var preferredLanguage: [String:String] = [:]
    private let vocabulary = ["SVM","React","Python","SQL","SQLite","REST API","Flask","JavaScript","Random Forest","KNN","IoU","F1","CTF","API","机器学习","语义分割","特征提取","随机森林","训练集","验证集","测试集","自我介绍","项目经历","数据库","前端","后端"]
    private var nextID = 1
    private var authorized = false
    private var asking = false
    private var epoch = UUID()
    private var stopped = false
    private let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16000, channels: 1, interleaved: false)!
    func pcm(_ data: Data, speaker: String, timestamp: Double) {
        guard !stopped, data.count > 0, data.count <= 64000, data.count % 4 == 0 else { return }
        if !authorized {
            guard !asking else { return }
            asking = true; let generation = epoch
            SFSpeechRecognizer.requestAuthorization { status in
                DispatchQueue.main.async {
                    self.asking = false
                    guard self.epoch == generation else { return }
                    guard status == .authorized else { self.stopped=true; report("请在系统设置中允许 MeetingCopilot 的语音识别权限，再重新开始。"); return }
                    self.authorized = true
                    self.prepareRecognizers()
                }
            }
            return
        }
        let n = data.count/4
        var energy: Double = 0
        data.withUnsafeBytes { bytes in
            for i in 0..<n { let sample=bytes.loadUnaligned(fromByteOffset:i*4,as:Float.self); energy += Double(sample*sample) }
        }
        let sound = energy/Double(n) > 0.00001
        var active = current[speaker]
        if active == nil {
            var before = preroll[speaker] ?? Data(); before.append(data)
            if before.count > 19200 { before.removeFirst(before.count-19200) }
            preroll[speaker] = before
            guard sound else { return }
            active = begin(speaker: speaker, timestamp: timestamp-Double(before.count/4)/16)
            preroll[speaker] = Data()
            if let active=active { append(before,to:active) }
        } else if let active=active { append(data,to:active) }
        guard let active=active else { return }
        if sound { active.ended=timestamp }
        silence[speaker] = sound ? 0 : (silence[speaker] ?? 0)+n
        if (silence[speaker] ?? 0) >= 12800 || active.frames >= 320000 {
            close(active)
        }
    }
    private func prepareRecognizers() {
        recognizers=[:]
        for (key,locale) in [("zh","zh-CN"),("en","en-US")] {
            if let r=SFSpeechRecognizer(locale:Locale(identifier:locale)),r.isAvailable,r.supportsOnDeviceRecognition { r.queue = .main; recognizers[key]=r }
        }
    }
    private func begin(speaker: String,timestamp: Double) -> Utterance? {
        let keys = language == "chinese" ? ["zh"] : language == "english" ? ["en"] : ["zh","en"]
        guard keys.allSatisfy({ recognizers[$0] != nil }) else { stopped=true; report("所选语言的 Mac 本机语音资源不可用。请在系统听写中准备中文/英文资源；不会回退到云语音。"); return nil }
        if pending.count >= 6 { report("本机识别来不及处理音频，已跳过当前段。",fatal:false); return nil }
        let u=Utterance(id:nextID,speaker:speaker,timestamp:timestamp); nextID += 1
        pending[u.id]=u; current[speaker]=u; silence[speaker]=0
        for key in keys { u.candidates[key]=Candidate() }
        for key in keys {
            let request=SFSpeechAudioBufferRecognitionRequest()
            request.requiresOnDeviceRecognition=true; request.shouldReportPartialResults=true; request.addsPunctuation=true
            request.taskHint = .dictation
            request.contextualStrings = vocabulary
            u.requests[key]=request
            let task=recognizers[key]!.recognitionTask(with:request) { [weak self,weak u] result,error in
                DispatchQueue.main.async {
                    guard let self=self,let u=u,!u.delivered else { return }
                    if let result=result {
                        let segments=result.bestTranscription.segments
                        u.candidates[key]?.text=String(result.bestTranscription.formattedString.prefix(10000))
                        u.candidates[key]?.confidence=segments.isEmpty ? 0 : segments.reduce(0){$0+$1.confidence}/Float(segments.count)
                        u.candidates[key]?.done=result.isFinal
                    } else if let error=error as NSError? {
                        u.candidates[key]?.done=true
                        if !(error.domain == "kAFAssistantErrorDomain" && error.code == 1110) { u.candidates[key]?.valid=false }
                    }
                    if self.current[u.speaker]?.id == u.id {
                        let (text,_)=pick(u.candidates["zh"],u.candidates["en"],preferred:self.preferredLanguage[u.speaker])
                        send(["kind":"partial","speaker":u.speaker,"text":text])
                    }
                    if u.candidates.values.allSatisfy({$0.done}) {
                        if !u.finishing { self.close(u) }
                        self.finish(u)
                    }
                }
            }
            u.tasks.append(task)
        }
        return u
    }
    private func append(_ data:Data,to u:Utterance) {
        let frames=data.count/4
        guard let buffer=AVAudioPCMBuffer(pcmFormat:format,frameCapacity:AVAudioFrameCount(frames)) else{return}
        buffer.frameLength=AVAudioFrameCount(frames)
        data.withUnsafeBytes { bytes in if let base=bytes.baseAddress { memcpy(buffer.floatChannelData![0],base,data.count) } }
        u.frames += frames
        for request in u.requests.values { request.append(buffer) }
    }
    private func close(_ u:Utterance) {
        guard !u.finishing else{return}; u.finishing=true
        u.closedAt=max(u.ended,Date().timeIntervalSince1970*1000)
        if current[u.speaker]?.id == u.id { current[u.speaker]=nil }
        for request in u.requests.values { request.endAudio() }
        u.timer=Timer.scheduledTimer(withTimeInterval:3,repeats:false){[weak self,weak u]_ in if let u=u{self?.finish(u)} }
    }
    private func finish(_ u:Utterance) {
        guard !u.delivered else{return};u.delivered=true
        let (text,lang)=pick(u.candidates["zh"],u.candidates["en"],preferred:self.preferredLanguage[u.speaker])
        if !text.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty {
            if language == "auto", text.count >= 4, (u.candidates[lang]?.confidence ?? 0) >= 0.5 { preferredLanguage[u.speaker]=lang }
            let now=Date().timeIntervalSince1970*1000
            send(["kind":"segment","id":u.id,"text":text,"lang":lang,"speaker":u.speaker,"audioMs":Double(u.frames)/16,
                  "timings":finalTimings(start:u.started,lastVoice:u.ended,closed:u.closedAt ?? now,finished:now)])
        } else if !u.candidates.values.contains(where:{$0.valid}) { report("Mac 本机识别中断，请检查语音资源后重试。",fatal:false) }
        if current[u.speaker] == nil { send(["kind":"partial","speaker":u.speaker,"text":""]) }
        u.cancel(); pending[u.id]=nil
    }
    func flush() { epoch=UUID(); for u in Array(current.values){close(u)};preroll=[:];silence=[:] }
    func configure(_ language:String) { flush(); self.language=language;preferredLanguage=[:];stopped=false;if authorized {prepareRecognizers()} }
    func stop(){epoch=UUID();stopped=true;for u in pending.values{u.delivered=true;u.cancel()};pending=[:];current=[:];preroll=[:]}
}

final class SystemAudio: NSObject,SCStreamOutput,SCStreamDelegate {
    private var stream:SCStream?
    private var generation=UUID()
    private let queue=DispatchQueue(label:"meetingcopilot.mac.system-audio")
    private let lock=NSLock()
    private var liveStream:SCStream?
    func start() {
        let run=UUID(); generation=run
        Task { @MainActor in
            do {
                let content=try await SCShareableContent.excludingDesktopWindows(true,onScreenWindowsOnly:true)
                guard generation==run else{return}
                guard let display=content.displays.first else {throw NSError(domain:"audio",code:1)}
                let mine=content.applications.filter{$0.processID==ProcessInfo.processInfo.processIdentifier}
                let filter=SCContentFilter(display:display,excludingApplications:mine,exceptingWindows:[])
                let config=SCStreamConfiguration();config.capturesAudio=true;config.excludesCurrentProcessAudio=true
                config.sampleRate=16000;config.channelCount=1;config.width=2;config.height=2;config.showsCursor=false
                config.minimumFrameInterval=CMTime(value:1,timescale:1);config.queueDepth=3
                let stream=SCStream(filter:filter,configuration:config,delegate:self);self.stream=stream
                lock.withLock{liveStream=stream}
                try stream.addStreamOutput(self,type:.audio,sampleHandlerQueue:queue)
                try stream.addStreamOutput(self,type:.screen,sampleHandlerQueue:queue)
                try await stream.startCapture()
                guard generation==run else{try? await stream.stopCapture();return}
                send(["kind":"capture-started"])
            } catch { guard generation==run else{return};stop();report("无法读取电脑声音，请在系统设置中允许屏幕与系统音频录制后重试。") }
        }
    }
    func stop(){generation=UUID();lock.withLock{liveStream=nil};stream?.stopCapture{_ in};stream=nil}
    func stream(_ stream:SCStream,didStopWithError error:Error){DispatchQueue.main.async{[weak self]in guard let self=self,self.stream===stream else{return};self.stop();report("电脑声音捕获已中断。")}}
    func stream(_ stream:SCStream,didOutputSampleBuffer sampleBuffer:CMSampleBuffer,of type:SCStreamOutputType){
        guard type == .audio, lock.withLock({liveStream===stream}),sampleBuffer.isValid,
              let description=CMSampleBufferGetFormatDescription(sampleBuffer),
              let format=AVAudioFormat(cmAudioFormatDescription:description) as AVAudioFormat? else{return}
        let count=CMSampleBufferGetNumSamples(sampleBuffer)
        guard count>0,count<=16000,let buffer=AVAudioPCMBuffer(pcmFormat:format,frameCapacity:AVAudioFrameCount(count)) else{return}
        buffer.frameLength=AVAudioFrameCount(count)
        guard CMSampleBufferCopyPCMDataIntoAudioBufferList(sampleBuffer,at:0,frameCount:Int32(count),into:buffer.mutableAudioBufferList)==noErr,
              format.commonFormat == .pcmFormatFloat32,format.channelCount==1,abs(format.sampleRate-16000)<1,
              let samples=buffer.floatChannelData?[0] else{return}
        let data=Data(bytes:samples,count:count*4)
        send(["kind":"pcm","pcm":data.base64EncodedString(),"captureTs":Date().timeIntervalSince1970*1000])
    }
}

if CommandLine.arguments.contains("--self-test") {
    let z=Candidate(text:"中文问题",confidence:0.8,done:true,valid:true)
    let e=Candidate(text:"English question",confidence:0.7,done:true,valid:true)
    precondition(pick(z,e).1 == "zh")
    precondition(pick(nil,e).1 == "en")
    precondition(pick(Candidate(text:"English",confidence:0.9),e).1 == "en")
    precondition(pick(Candidate(text:"中文句子",confidence:0.7,done:true),Candidate(text:"partial",confidence:0.9,done:false)).1 == "zh")
    precondition(pick(Candidate(text:"猜测",confidence:0.55,done:true),Candidate(text:"completed English",confidence:0.6,done:true),preferred:"en").1 == "en")
    precondition(pick(Candidate(text:"这是完整中文",confidence:0.7,done:true),Candidate(text:"English",confidence:0.7,done:true),preferred:"en").1 == "zh")
    precondition(pick(Candidate(text:"无效",confidence:1,done:true,valid:false),e).1 == "en")
    precondition(pick(Candidate(text:"中文",confidence:0.9,done:true),Candidate(text:"English",confidence:0.4,done:true),preferred:"en").1 == "zh")
    let timing=finalTimings(start:0,lastVoice:10000,closed:10800,finished:11000)
    precondition(timing["inferEndTs"]!-timing["inferStartTs"]! == 200)
    precondition(timing["inferEndTs"]!-timing["speechEndTs"]! == 1000)
    send(["passed":true,"checks":10,"audioStarted":false,"extraRecognitionPasses":0,"endpointSilenceMs":800,"finalizationLimitMs":3000]);exit(0)
}
let captureOnly=CommandLine.arguments.contains("--capture-only")
let speech=SpeechRuntime(),audio=SystemAudio()
send(["kind":"ready","loadMs":0,"warmMs":0,"ep":"Apple Speech · on-device","gpuSuspect":false])
DispatchQueue.global(qos:.userInitiated).async {
    while let line=readLine(){
        guard line.utf8.count<=100000,let data=line.data(using:.utf8),let message=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any] else{continue}
        DispatchQueue.main.async {
            switch message["type"] as? String {
            case "pcm":
                guard !captureOnly,let encoded=message["pcm"] as? String,let pcm=Data(base64Encoded:encoded) else{return}
                speech.pcm(pcm,speaker:message["channel"] as? String == "me" ? "me":"them",timestamp:message["captureTs"] as? Double ?? Date().timeIntervalSince1970*1000)
            case "config":speech.configure(message["language"] as? String ?? "auto")
            case "flush":speech.flush()
            case "start":if captureOnly {audio.start()}
            case "stop":audio.stop();speech.flush()
            case "shutdown":speech.stop();audio.stop();exit(0)
            default:break
            }
        }
    }
    DispatchQueue.main.async{speech.stop();audio.stop();exit(0)}
}
RunLoop.main.run()
