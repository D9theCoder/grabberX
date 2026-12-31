// How an error reaches Rust: no exception may leave C++.
#pragma once

#include <cstdio>

#include "network.h"

namespace neural {

/// Runs `body`, and writes what went wrong into `error` when something did.
template <typename Body>
bool guarded(char* error, int room, Body body) {
    try {
        body();
        return true;
    } catch (const Failure& failure) {
        std::snprintf(error, static_cast<size_t>(room), "%s", failure.text.c_str());
    } catch (...) {
        std::snprintf(error, static_cast<size_t>(room), "RIFE failed unexpectedly");
    }
    return false;
}

}  // namespace neural
