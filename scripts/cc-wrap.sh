#!/bin/sh
# zig cc cannot parse cc-rs's "--target=x86_64-unknown-linux-gnu"; drop it (host builds only).
for a in "$@"; do shift; case "$a" in --target=*) ;; *) set -- "$@" "$a";; esac; done
exec cc "$@"
