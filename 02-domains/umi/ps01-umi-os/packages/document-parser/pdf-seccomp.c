#define _GNU_SOURCE
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <unistd.h>
#include <node_api.h>
#include "pdf-seccomp-policy.h"

static napi_value install(napi_env env, napi_callback_info info) {
    struct sock_fprog program = {
        .len = sizeof(instructions) / sizeof(instructions[0]),
        .filter = instructions,
    };
    napi_value undefined;
    (void) info;
    if (napi_get_undefined(env, &undefined) != napi_ok ||
        geteuid() == 0 ||
        prctl(PR_SET_NO_NEW_PRIVS, 1UL, 0UL, 0UL, 0UL) != 0 ||
        syscall(SYS_seccomp, SECCOMP_SET_MODE_FILTER, SECCOMP_FILTER_FLAG_TSYNC, &program) != 0) {
        napi_throw_error(env, "PARSER_SANDBOX_UNAVAILABLE", "PARSER_SANDBOX_UNAVAILABLE");
        return NULL;
    }
    return undefined;
}

static napi_value finish(napi_env env, napi_callback_info info) {
    size_t count = 1;
    napi_value arg;
    int status = 1;
    if (napi_get_cb_info(env, info, &count, &arg, NULL, NULL) != napi_ok ||
        count != 1 || napi_get_value_int32(env, arg, &status) != napi_ok) {
        status = 1;
    }
    // The JS result was written synchronously. Let the kernel close the pipes
    // without Node's post-extraction terminal reconfiguration.
    _exit(status == 0 ? 0 : 1);
}

NAPI_MODULE_INIT() {
    napi_value installer, finisher;
    if (napi_create_function(env, "install", NAPI_AUTO_LENGTH, install, NULL, &installer) != napi_ok ||
        napi_set_named_property(env, exports, "install", installer) != napi_ok ||
        napi_create_function(env, "finish", NAPI_AUTO_LENGTH, finish, NULL, &finisher) != napi_ok ||
        napi_set_named_property(env, exports, "finish", finisher) != napi_ok) {
        napi_throw_error(env, "PARSER_SANDBOX_UNAVAILABLE", "PARSER_SANDBOX_UNAVAILABLE");
        return NULL;
    }
    return exports;
}
