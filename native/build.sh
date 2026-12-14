#!/usr/bin/env sh
set -eu
: "${ISUP_INCLUDE:?Set ISUP_INCLUDE to the directory containing HCISUPCMS.h}"
: "${ISUP_LIB_DIR:?Set ISUP_LIB_DIR to the directory containing libHCISUPCMS.so}"
mkdir -p build
"${CXX:-c++}" -std=c++17 -O2 -pthread -I"$ISUP_INCLUDE" native/bridge.cpp \
    -L"$ISUP_LIB_DIR" -Wl,-rpath-link,"$ISUP_LIB_DIR" -lHCISUPCMS -lHCISUPStream -o build/isup-bridge
