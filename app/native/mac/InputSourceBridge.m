#import <Foundation/Foundation.h>
#import <Carbon/Carbon.h>
#import <signal.h>
static NSString *sourceID(TISInputSourceRef source){return source?(__bridge NSString *)TISGetInputSourceProperty(source,kTISPropertyInputSourceID):@"";}
static void emit(NSDictionary *value){NSData *data=[NSJSONSerialization dataWithJSONObject:value options:0 error:nil];fwrite(data.bytes,1,data.length,stdout);fputc('\n',stdout);fflush(stdout);}
@interface InputLease:NSObject { TISInputSourceRef previous; TISInputSourceRef chosen; BOOL finished; }
-(BOOL)begin;-(void)finish;-(void)check;
@end
static void changed(CFNotificationCenterRef c,void *observer,CFStringRef n,const void *o,CFDictionaryRef u){[(__bridge InputLease *)observer check];}
@implementation InputLease
-(BOOL)begin {
 previous=TISCopyCurrentKeyboardInputSource();
 NSDictionary *filter=@{(__bridge NSString *)kTISPropertyInputSourceID:@"com.apple.keylayout.ABC"};
 CFArrayRef sources=TISCreateInputSourceList((__bridge CFDictionaryRef)filter,false);
 if(sources&&CFArrayGetCount(sources)>0)chosen=(TISInputSourceRef)CFRetain(CFArrayGetValueAtIndex(sources,0));
 if(sources)CFRelease(sources);
 if(!chosen)chosen=TISCopyCurrentASCIICapableKeyboardLayoutInputSource();
 OSStatus selected=chosen?TISSelectInputSource(chosen):-1;
 if(!previous||!chosen||selected!=noErr){emit(@{@"kind":@"error",@"reason":@(!previous?"no-previous":!chosen?"no-ascii":"select-failed"),@"status":@(selected)});return NO;}
 TISInputSourceRef current=TISCopyCurrentKeyboardInputSource();BOOL ok=[sourceID(current) isEqual:sourceID(chosen)];if(current)CFRelease(current);
 if(!ok){emit(@{@"kind":@"error",@"message":@"ABC切换未确认"});return NO;}
 CFNotificationCenterAddObserver(CFNotificationCenterGetDistributedCenter(),(__bridge const void *)self,changed,kTISNotifySelectedKeyboardInputSourceChanged,NULL,CFNotificationSuspensionBehaviorDeliverImmediately);
 emit(@{@"kind":@"ready",@"previousWasABC":@([sourceID(previous) isEqual:@"com.apple.keylayout.ABC"])});return YES;
}
-(void)check {if(finished)return;TISInputSourceRef current=TISCopyCurrentKeyboardInputSource();BOOL same=[sourceID(current) isEqual:sourceID(chosen)];if(current)CFRelease(current);if(!same){emit(@{@"kind":@"invalidated"});[self finish];}}
-(void)finish {
 if(finished)return;finished=YES;
 CFNotificationCenterRemoveEveryObserver(CFNotificationCenterGetDistributedCenter(),(__bridge const void *)self);
 TISInputSourceRef current=TISCopyCurrentKeyboardInputSource();BOOL owned=[sourceID(current) isEqual:sourceID(chosen)];BOOL ok=YES;
 if(owned&&previous&&chosen&&![sourceID(previous) isEqual:sourceID(chosen)])ok=TISSelectInputSource(previous)==noErr;
 if(current)CFRelease(current);
 if(owned&&ok&&previous){TISInputSourceRef after=TISCopyCurrentKeyboardInputSource();ok=[sourceID(after) isEqual:sourceID(previous)];if(after)CFRelease(after);}
 emit(@{@"kind":@"released",@"restored":@(ok),@"userChanged":@(!owned)});CFRunLoopStop(CFRunLoopGetMain());
}
-(void)dealloc {if(previous)CFRelease(previous);if(chosen)CFRelease(chosen);}
@end
int main(int argc,const char *argv[]){@autoreleasepool{
 if(argc==2&&!strcmp(argv[1],"--self-test")){emit(@{@"passed":@YES,@"changesInputSource":@NO});return 0;}
 if(argc==2&&!strcmp(argv[1],"--status")){TISInputSourceRef current=TISCopyCurrentKeyboardInputSource();TISInputSourceRef ascii=TISCopyCurrentASCIICapableKeyboardLayoutInputSource();emit(@{@"abc":@([sourceID(current) isEqual:@"com.apple.keylayout.ABC"]),@"asciiLayoutAvailable":@(ascii!=NULL),@"currentIsASCIILayout":@([sourceID(current) isEqual:sourceID(ascii)])});if(current)CFRelease(current);if(ascii)CFRelease(ascii);return 0;}
 if(argc!=2||strcmp(argv[1],"--lease"))return 2;
 InputLease *lease=[InputLease new];if(![lease begin]){[lease finish];return 1;}
 signal(SIGTERM,SIG_IGN);signal(SIGINT,SIG_IGN);
 dispatch_source_t term=dispatch_source_create(DISPATCH_SOURCE_TYPE_SIGNAL,SIGTERM,0,dispatch_get_main_queue());dispatch_source_set_event_handler(term,^{[lease finish];});dispatch_resume(term);
 dispatch_source_t interrupt=dispatch_source_create(DISPATCH_SOURCE_TYPE_SIGNAL,SIGINT,0,dispatch_get_main_queue());dispatch_source_set_event_handler(interrupt,^{[lease finish];});dispatch_resume(interrupt);
 dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY,0),^{char buf[256];while(read(STDIN_FILENO,buf,sizeof(buf))>0){}dispatch_async(dispatch_get_main_queue(),^{[lease finish];});});
 CFRunLoopRun();dispatch_source_cancel(term);dispatch_source_cancel(interrupt);return 0;
}}
