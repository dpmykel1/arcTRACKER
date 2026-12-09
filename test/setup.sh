#!/usr/bin/env bash
# Fetches TensorFlow.js from npm into test/vendor so the tests can run the body model offline
# (the app itself loads it from cdn.jsdelivr.net).
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p vendor && tmp=$(mktemp -d)
curl -sSfL -o "$tmp/tfjs.tgz" https://registry.npmjs.org/@tensorflow/tfjs/-/tfjs-4.22.0.tgz
tar xzf "$tmp/tfjs.tgz" -C "$tmp" package/dist/tf.min.js && cp "$tmp/package/dist/tf.min.js" vendor/ && rm -rf "$tmp"
echo "test/vendor/tf.min.js ready"
