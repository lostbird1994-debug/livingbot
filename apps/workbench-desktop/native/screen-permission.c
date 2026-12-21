// Electron has no API that asks macOS for Screen Recording: systemPreferences only reports
// the status, and desktopCapturer never raises the system dialog. CoreGraphics does, but only
// from inside the app's own process, so the shell loads this tiny addon. Tools the app starts
// inherit the grant, which is why the prompt has to come from the app itself.
#include <CoreGraphics/CoreGraphics.h>
#include <node_api.h>

static napi_value Granted(napi_env env, napi_callback_info info) {
  napi_value result;
  napi_get_boolean(env, CGPreflightScreenCaptureAccess(), &result);
  return result;
}

static napi_value Request(napi_env env, napi_callback_info info) {
  bool granted = CGPreflightScreenCaptureAccess();
  if (!granted) {
    // Raises the system's Screen Recording dialog; the answer arrives asynchronously.
    CGRequestScreenCaptureAccess();
    granted = CGPreflightScreenCaptureAccess();
  }
  napi_value result;
  napi_get_boolean(env, granted, &result);
  return result;
}

static napi_value Init(napi_env env, napi_value exports) {
  napi_value granted;
  napi_value request;
  napi_create_function(env, "granted", NAPI_AUTO_LENGTH, Granted, NULL, &granted);
  napi_create_function(env, "request", NAPI_AUTO_LENGTH, Request, NULL, &request);
  napi_set_named_property(env, exports, "granted", granted);
  napi_set_named_property(env, exports, "request", request);
  return exports;
}

NAPI_MODULE(screen_permission, Init)
