#!/bin/sh
set -eu
executable='${executable}'
case "$1" in
  remove|purge|0)
    update-alternatives --remove "$executable" '/opt/${sanitizedProductName}/${executable}' || true
    profile="/etc/apparmor.d/$executable"
    if [ -f "$profile" ]; then
      if command -v aa-enabled >/dev/null 2>&1 && aa-enabled -q && ! ischroot; then
        apparmor_parser -R "$profile" || true
      fi
      rm -f "$profile"
    fi
    rm -f "/usr/share/mime/packages/$executable.xml"
    if command -v update-mime-database >/dev/null 2>&1; then
      update-mime-database /usr/share/mime || true
    fi
    if command -v update-desktop-database >/dev/null 2>&1; then
      update-desktop-database /usr/share/applications || true
    fi
    ;;
esac
