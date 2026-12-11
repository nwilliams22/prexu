// Frame-time recorder for the perf harness (BAD-799). Listens for X DAMAGE on the root window of the
// session's private Xvfb display and prints one line per screen update: CLOCK_MONOTONIC milliseconds.
// Drawing into any child window (the app's toplevel, WebKit's surface, the mpv video surface) damages
// the root on a non-composited server, so each line is one delivered update of what is on screen.
// Updates that arrive before the previous one is acknowledged coalesce into one line, which is what
// a frame is. Nothing is injected into the app, so it measures the release build as shipped.
//
// Build: cc -O2 -o xframes scripts/perf/xframes.c -lX11 -lXdamage -lXfixes
// Run:   DISPLAY=:N xframes > frames.txt   (stop with SIGTERM; output is flushed per line)
#include <X11/Xlib.h>
#include <X11/extensions/Xdamage.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/select.h>
#include <time.h>

static volatile sig_atomic_t stop;
static void on_term(int sig) { (void)sig; stop = 1; }

int main(void) {
  Display *dpy = XOpenDisplay(NULL);
  if (!dpy) { fprintf(stderr, "xframes: cannot open display\n"); return 2; }
  int ev_base, err_base;
  if (!XDamageQueryExtension(dpy, &ev_base, &err_base)) { fprintf(stderr, "xframes: no DAMAGE extension\n"); return 2; }
  signal(SIGTERM, on_term);
  signal(SIGINT, on_term);
  Damage dmg = XDamageCreate(dpy, DefaultRootWindow(dpy), XDamageReportNonEmpty);
  XSync(dpy, False);
  setvbuf(stdout, NULL, _IOLBF, 0);
  int fd = ConnectionNumber(dpy);
  while (!stop) {
    if (!XPending(dpy)) {
      fd_set rd; FD_ZERO(&rd); FD_SET(fd, &rd);
      struct timeval tv = { 0, 200000 };
      if (select(fd + 1, &rd, NULL, NULL, &tv) <= 0) continue;
    }
    while (XPending(dpy)) {
      XEvent ev; XNextEvent(dpy, &ev);
      if (ev.type == ev_base + XDamageNotify) {
        struct timespec ts; clock_gettime(CLOCK_MONOTONIC, &ts);
        printf("%.3f\n", ts.tv_sec * 1e3 + ts.tv_nsec / 1e6);
        XDamageSubtract(dpy, dmg, None, None);
      }
    }
  }
  XDamageDestroy(dpy, dmg);
  XCloseDisplay(dpy);
  return 0;
}
