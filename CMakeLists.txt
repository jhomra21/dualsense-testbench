cmake_minimum_required(VERSION 3.20)
project(dualsense_core LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

# The shared core has no heap, no exceptions, no RTTI and no libc dependencies beyond the compiler
# builtins, so the same sources also build as freestanding wasm32 (tools/build-wasm.ts).
add_library(dualsense_core STATIC
  core/ds_api.cpp
  core/ds_audio.cpp
  core/ds_diagnostics.cpp
  core/ds_math.cpp
  core/ds_protocol.cpp
  core/ds_text.cpp)
target_include_directories(dualsense_core PUBLIC core)

add_executable(dualsense-cli tools/dualsense-cli.cpp tools/win32_hid.cpp tools/ws_bridge.cpp)
target_link_libraries(dualsense-cli PRIVATE dualsense_core)

if(MSVC)
  target_compile_options(dualsense_core PRIVATE /W4 /WX /permissive- /utf-8 /fp:strict)
  target_compile_options(dualsense-cli PRIVATE /W4 /WX /permissive- /utf-8 /EHsc)
else()
  target_compile_options(dualsense_core PRIVATE -Wall -Wextra -Wpedantic -Werror -ffp-contract=off -fno-exceptions -fno-rtti)
  target_compile_options(dualsense-cli PRIVATE -Wall -Wextra -Wpedantic -Werror)
endif()

if(WIN32)
  target_link_libraries(dualsense-cli PRIVATE hid setupapi ws2_32)
endif()
