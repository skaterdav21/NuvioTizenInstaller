"""Adds TV Setup's self-update pieces to the decoded shell's AndroidManifest.xml:
the install permission and UpdateActivity, reached through tvsetup-update:// links."""
import sys

path = sys.argv[1]
text = open(path, encoding="utf-8").read()
perm = '<uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES"/>'
activity = (
    '<activity android:name="tv.setup.UpdateActivity" android:exported="true" '
    'android:launchMode="singleTop" android:excludeFromRecents="true" '
    'android:theme="@android:style/Theme.Translucent.NoTitleBar">'
    '<intent-filter><action android:name="android.intent.action.VIEW"/>'
    '<category android:name="android.intent.category.DEFAULT"/>'
    '<data android:scheme="tvsetup-update"/></intent-filter></activity>'
)
if perm not in text:
    text = text.replace('<uses-permission android:name="android.permission.INTERNET"/>',
                        '<uses-permission android:name="android.permission.INTERNET"/>\n    ' + perm, 1)
if "tv.setup.UpdateActivity" not in text:
    text = text.replace("</application>", "    " + activity + "\n    </application>", 1)
assert perm in text and "tv.setup.UpdateActivity" in text, "manifest patch failed"
open(path, "w", encoding="utf-8").write(text)
print("manifest: install permission + UpdateActivity added")
