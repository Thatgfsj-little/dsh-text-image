#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
for ver in 0.3.0-alpha.1 0.3.0-rc.{1..5} 0.4.0-alpha.1 0.4.0-rc.1; do
  target="target/matrix/$ver"
  mkdir -p "$target/bin"
  npm install --prefer-offline --prefix "$target" --ignore-scripts --save-exact --no-audit --no-fund @deepseek-ai/dsh-{llm,tools,attachment}@"$ver"
  cp index.js compact.js compact.test.js "$target/"
  cp bin/dsh-text-image "$target/bin/"
  npm pkg set type=module --prefix "$target"
  node "$target/compact.test.js" "$ver"
done
