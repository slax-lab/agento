// Stable Node-API ABI. This library has no executable entry point or run loop.
#include <node_api.h>
#include <stdlib.h>
extern char *ac_system(const char *input);

static napi_value invoke(napi_env env, napi_callback_info info) {
  napi_value arg, result;
  size_t argc = 1, size;
  if (napi_get_cb_info(env, info, &argc, &arg, NULL, NULL) != napi_ok || !argc ||
      napi_get_value_string_utf8(env, arg, NULL, 0, &size) != napi_ok || size > 262144) {
    napi_throw_type_error(env, NULL, "Invalid platform request");
    return NULL;
  }
  char *input = malloc(size + 1);
  if (!input || napi_get_value_string_utf8(env, arg, input, size + 1, &size) != napi_ok) {
    free(input);
    napi_throw_error(env, NULL, "Invalid input");
    return NULL;
  }
  char *answer = ac_system(input);
  free(input);
  if (!answer) { napi_throw_error(env, NULL, "Platform unavailable"); return NULL; }
  napi_status status = napi_create_string_utf8(env, answer, NAPI_AUTO_LENGTH, &result);
  free(answer);
  return status == napi_ok ? result : NULL;
}

NAPI_MODULE_INIT() {
  napi_value method;
  if (napi_create_function(env, "system", NAPI_AUTO_LENGTH, invoke, NULL, &method) != napi_ok) return NULL;
  return method;
}
