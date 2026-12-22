#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
target=$(mise exec -- node --input-type=module -e 'import {hostEditor} from "../../scripts/host-editor.ts"; console.log(hostEditor().key)')
cd "../$target"
mise exec -- npm run build
