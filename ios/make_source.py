"""Writes altstore-source.json for a release: an AltStore / SideStore source with TV Setup's
latest IPA, so the iPads see new versions and install them from the store app.
Usage: make_source.py VERSION BUILD IPA_PATH CHANGELOG OUT"""
import datetime
import json
import os
import sys

version, build, ipa, changelog, out = sys.argv[1:6]
repo = "skaterdav21/NuvioTizenInstaller"
notes = open(changelog, encoding="utf-8").read().split("\n## ")[0]
notes = "\n".join(notes.splitlines()[1:]).strip().replace("**", "")
source = {
    "name": "TV Setup",
    "identifier": "io.github.skaterdav21.tvsetup.source",
    "sourceURL": f"https://github.com/{repo}/releases/latest/download/altstore-source.json",
    "website": f"https://github.com/{repo}",
    "apps": [{
        "name": "TV Setup",
        "bundleIdentifier": "io.github.skaterdav21.tvsetup",
        "developerName": "skaterdav21",
        "subtitle": "Nuvio, clean home screens and no ads on your TVs",
        "localizedDescription": "Sets up Samsung, LG, Android TV, Shield, onn and Fire TV from your iPad: installs Nuvio, swaps in a clean home screen and removes ads and tracking.",
        "iconURL": f"https://raw.githubusercontent.com/{repo}/main/ios/TVSetup/Assets.xcassets/AppIcon.appiconset/icon-1024.png",
        "tintColor": "3E7BFA",
        "category": "utilities",
        "versions": [{
            "version": version,
            "buildVersion": build,
            "date": datetime.date.today().isoformat(),
            "localizedDescription": notes[:4000],
            "downloadURL": f"https://github.com/{repo}/releases/download/v{version}/TVSetup-{version}.ipa",
            "size": os.path.getsize(ipa),
            "minOSVersion": "14.0",
        }],
        "appPermissions": {
            "entitlements": [],
            "privacy": {"NSLocalNetworkUsageDescription": "TV Setup finds and sets up the TVs and streaming boxes on your Wi-Fi."},
        },
    }],
    "news": [],
}
with open(out, "w", encoding="utf-8") as f:
    json.dump(source, f, indent=1)
print(f"{out}: TV Setup {version} ({os.path.getsize(ipa)} bytes)")
