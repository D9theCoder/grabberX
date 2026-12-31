#include <dlfcn.h>
#include <stdio.h>
int main(void) {
  setvbuf(stdout, 0, _IOLBF, 0);
  void* l = dlopen("/data/local/tmp/libgrabberx_neural.so", RTLD_NOW);
  if (!l) { puts(dlerror()); return 2; }
  puts("library loaded");
  ((void (*)(void))dlsym(l, "phone_try"))();
  return 0;
}
