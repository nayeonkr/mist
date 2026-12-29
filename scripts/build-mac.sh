#!/bin/sh
# Mac 설치 파일(.dmg) 만들기: Apple Silicon·Intel 겸용, 임시(ad-hoc) 서명 포함
# 서명이 아예 없으면 다른 Mac에서 "손상되었기 때문에 열 수 없습니다"가 떠서, 임시 서명을 해요.
set -e
cd "$(dirname "$0")/.."
VERSION=$(node -p "require('./package.json').version")
APP="dist/mac-universal/mist.app"

rm -rf dist
# 메뉴 막대 아이콘 위치를 읽는 도우미 (Apple Silicon·Intel 겸용으로 만들어요)
if [ native/trayspot.swift -nt native/trayspot ] || [ ! -f native/trayspot ]; then
  swiftc -O -target arm64-apple-macos11 native/trayspot.swift -o native/trayspot-arm64
  swiftc -O -target x86_64-apple-macos11 native/trayspot.swift -o native/trayspot-x64
  lipo -create native/trayspot-arm64 native/trayspot-x64 -output native/trayspot
  rm native/trayspot-arm64 native/trayspot-x64
  codesign --force --sign - native/trayspot
fi
npx electron-builder --mac dir --universal
codesign --force --deep --sign - "$APP"
codesign --verify --deep --strict "$APP"
npx electron-builder --mac dmg --universal --prepackaged "$APP"
echo "완성: dist/mist-$VERSION-universal.dmg"
