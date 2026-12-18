#import "NodeRunner.h"
#import <NodeMobile/NodeMobile.h>
#include <stdlib.h>
#include <string.h>

@implementation NodeRunner

static BOOL started = NO;

+ (void)startWithScript:(NSString *)scriptPath environment:(NSDictionary<NSString *, NSString *> *)env {
  @synchronized (self) {
    if (started) return; // node can only start once per process
    started = YES;
  }
  for (NSString *key in env) setenv(key.UTF8String, env[key].UTF8String, 1);
  NSArray<NSString *> *arguments = @[@"node", scriptPath];
  NSThread *thread = [[NSThread alloc] initWithBlock:^{
    // nodejs-mobile expects argv laid out in one contiguous buffer.
    size_t total = 0;
    for (NSString *arg in arguments) total += strlen(arg.UTF8String) + 1;
    char *buffer = (char *)calloc(total, sizeof(char));
    char **argv = (char **)calloc(arguments.count + 1, sizeof(char *));
    char *cursor = buffer;
    int argc = 0;
    for (NSString *arg in arguments) {
      const char *value = arg.UTF8String;
      size_t length = strlen(value);
      memcpy(cursor, value, length);
      argv[argc++] = cursor;
      cursor += length + 1;
    }
    node_start(argc, argv);
  }];
  thread.stackSize = 2 * 1024 * 1024;
  thread.name = @"nodejs";
  [thread start];
}

@end
