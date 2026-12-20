#!/bin/sh
# Runs MumblingToad with the Node beside it, from anywhere and through links.
self=$0
while [ -L "$self" ]; do
    target=$(readlink "$self")
    case $target in
        /*) self=$target ;;
        *) self=$(dirname "$self")/$target ;;
    esac
done
here=$(CDPATH= cd -- "$(dirname "$self")" && pwd -P) || exit 1
exec "$here/node" "$here/app/dist/cli.js" "$@"
