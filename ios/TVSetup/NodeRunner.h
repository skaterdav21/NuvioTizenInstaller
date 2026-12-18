#import <Foundation/Foundation.h>

// Starts nodejs-mobile once, on its own thread with a 2 MB stack (what nodejs-mobile needs).
@interface NodeRunner : NSObject
+ (void)startWithScript:(NSString *)scriptPath environment:(NSDictionary<NSString *, NSString *> *)env;
@end
