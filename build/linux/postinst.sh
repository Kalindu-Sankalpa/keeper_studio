#!/bin/sh
set -eu

app_dir='/opt/${sanitizedProductName}'
executable='${executable}'
profile="/etc/apparmor.d/$executable"
mime="/usr/share/mime/packages/$executable.xml"
update-alternatives --install "/usr/bin/$executable" "$executable" "$app_dir/$executable" 100
chown root:root "$app_dir/chrome-sandbox"
chmod 4755 "$app_dir/chrome-sandbox"

if [ -d /etc/apparmor.d ] && command -v apparmor_parser >/dev/null 2>&1; then
  if apparmor_parser -Q "$app_dir/resources/apparmor-profile" >/dev/null 2>&1; then
    install -m 0644 "$app_dir/resources/apparmor-profile" "$profile"
    if command -v aa-enabled >/dev/null 2>&1 && aa-enabled -q && ! ischroot; then
      apparmor_parser -r "$profile" || true
    fi
  fi
fi
if [ -d /usr/share/mime/packages ]; then
  install -m 0644 "$app_dir/resources/mime-types.xml" "$mime"
fi
if command -v update-mime-database >/dev/null 2>&1; then
  update-mime-database /usr/share/mime || true
fi
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database /usr/share/applications || true
fi
