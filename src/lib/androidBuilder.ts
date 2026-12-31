export type HostOS = 'windows' | 'mac';
export type PhoneRamTier = '8gb' | '12gb' | '16gb';

interface ModelRecommendation {
  label: string;
  size: string;
  contextSize: number;
  notes: string;
}

export const RAM_TIER_MODELS: Record<PhoneRamTier, ModelRecommendation> = {
  '8gb': {
    label: '1.5B–3B Q4_K_M GGUF',
    size: '1.0–1.9 GB',
    contextSize: 2048,
    notes: 'Leaves comfortable headroom for Android OS, voice engine, and 3D avatar.',
  },
  '12gb': {
    label: '4B Q4_K_M GGUF',
    size: '2.4–2.8 GB',
    contextSize: 3072,
    notes: 'Balanced reasoning and natural conversation speed on flagship phones.',
  },
  '16gb': {
    label: '7B–8B Q4_K_M GGUF',
    size: '4.4–4.9 GB',
    contextSize: 4096,
    notes: 'Rich long-term dialogue quality while running fully on-device.',
  },
};

export function generateAndroidSetupScript(
  os: HostOS,
  ramTier: PhoneRamTier,
  companionName: string
): string {
  const safeName = companionName.replace(/[^a-zA-Z0-9 ]/g, '').trim() || 'Aria';
  const model = RAM_TIER_MODELS[ramTier];

  if (os === 'windows') {
    return `# ${safeName} — Automated Offline Android Companion Builder (Windows PowerShell)
# Target phone RAM: ${ramTier.toUpperCase()} (${model.label}, ${model.size})
# Prerequisites: Android Studio / JDK 17+, Node.js, adb on PATH, USB Debugging ON.

$ErrorActionPreference = "Stop"
$ProjectDir = "$HOME\\${safeName.replace(/\s+/g, '')}Companion"
Write-Host "Creating project at $ProjectDir..." -ForegroundColor Cyan

New-Item -ItemType Directory -Force -Path "$ProjectDir\\app\\libs" | Out-Null
New-Item -ItemType Directory -Force -Path "$ProjectDir\\app\\src\\main\\assets\\vendor\\three" | Out-Null
New-Item -ItemType Directory -Force -Path "$ProjectDir\\app\\src\\main\\java\\com\\companion\\local" | Out-Null
New-Item -ItemType Directory -Force -Path "$ProjectDir\\models\\vad" | Out-Null
New-Item -ItemType Directory -Force -Path "$ProjectDir\\models\\stt\\whisper-tiny" | Out-Null
New-Item -ItemType Directory -Force -Path "$ProjectDir\\models\\tts\\kokoro" | Out-Null

# 1. Fetch offline Three.js + @pixiv/three-vrm assets for WebView
Set-Location $ProjectDir
if (-not (Test-Path "$ProjectDir\\vendor_tmp")) {
  New-Item -ItemType Directory -Force -Path "$ProjectDir\\vendor_tmp" | Out-Null
  Set-Location "$ProjectDir\\vendor_tmp"
  npm init -y | Out-Null
  npm install three @pixiv/three-vrm | Out-Null
  Copy-Item "node_modules\\three\\build\\three.module.js" "$ProjectDir\\app\\src\\main\\assets\\vendor\\three\\" -Force
  Copy-Item "node_modules\\three\\examples\\jsm" "$ProjectDir\\app\\src\\main\\assets\\vendor\\three\\jsm" -Recurse -Force
  Copy-Item "node_modules\\@pixiv\\three-vrm\\lib\\three-vrm.module.min.js" "$ProjectDir\\app\\src\\main\\assets\\vendor\\" -Force
  Set-Location $ProjectDir
}

# 2. Write AndroidManifest.xml
@'
<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <uses-permission android:name="android.permission.RECORD_AUDIO" />
    <uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />
    <application
        android:allowBackup="true"
        android:label="${safeName}"
        android:largeHeap="true"
        android:theme="@style/Theme.AppCompat.NoActionBar">
        <activity
            android:name=".MainActivity"
            android:exported="true"
            android:screenOrientation="portrait">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
'@ | Set-Content "$ProjectDir\\app\\src\\main\\AndroidManifest.xml" -Encoding UTF8

# 3. Push model folder structure to connected Android phone (context=${model.contextSize})
Write-Host "Checking connected Android phone via adb..." -ForegroundColor Cyan
$devices = adb devices
if ($devices -match "device$") {
  $Base = "/sdcard/Android/data/com.companion.local/files/models"
  adb shell mkdir -p "$Base/vad" "$Base/stt/whisper-tiny" "$Base/tts/kokoro"
  Write-Host "Phone directories ready at $Base" -ForegroundColor Green
  Write-Host "Place your ${model.label} (.gguf) file in $ProjectDir\\models and re-run adb push." -ForegroundColor Yellow
} else {
  Write-Host "No phone detected yet. Enable USB Debugging and connect via USB before pushing models." -ForegroundColor Yellow
}

Write-Host "Project scaffold complete! Open $ProjectDir in Android Studio and press Run." -ForegroundColor Green
`;
  }

  return `#!/usr/bin/env bash
# ${safeName} — Automated Offline Android Companion Builder (macOS / Linux)
# Target phone RAM: ${ramTier.toUpperCase()} (${model.label}, ${model.size})
# Prerequisites: Android Studio / JDK 17+, Node.js, adb on PATH, USB Debugging ON.

set -euo pipefail
PROJECT_DIR="$HOME/${safeName.replace(/\s+/g, '')}Companion"
echo "Creating project at $PROJECT_DIR..."

mkdir -p "$PROJECT_DIR/app/libs"
mkdir -p "$PROJECT_DIR/app/src/main/assets/vendor/three"
mkdir -p "$PROJECT_DIR/app/src/main/java/com/companion/local"
mkdir -p "$PROJECT_DIR/models/vad" "$PROJECT_DIR/models/stt/whisper-tiny" "$PROJECT_DIR/models/tts/kokoro"

# 1. Fetch offline Three.js + @pixiv/three-vrm assets for WebView
if [ ! -d "$PROJECT_DIR/vendor_tmp" ]; then
  mkdir -p "$PROJECT_DIR/vendor_tmp"
  (
    cd "$PROJECT_DIR/vendor_tmp"
    npm init -y >/dev/null
    npm install three @pixiv/three-vrm >/dev/null
    cp node_modules/three/build/three.module.js "$PROJECT_DIR/app/src/main/assets/vendor/three/"
    cp -r node_modules/three/examples/jsm "$PROJECT_DIR/app/src/main/assets/vendor/three/jsm"
    cp node_modules/@pixiv/three-vrm/lib/three-vrm.module.min.js "$PROJECT_DIR/app/src/main/assets/vendor/"
  )
fi

# 2. Write AndroidManifest.xml
cat <<'EOF' > "$PROJECT_DIR/app/src/main/AndroidManifest.xml"
<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <uses-permission android:name="android.permission.RECORD_AUDIO" />
    <uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />
    <application
        android:allowBackup="true"
        android:label="${safeName}"
        android:largeHeap="true"
        android:theme="@style/Theme.AppCompat.NoActionBar">
        <activity
            android:name=".MainActivity"
            android:exported="true"
            android:screenOrientation="portrait">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
EOF

# 3. Prepare model directories on connected Android phone (context=${model.contextSize})
if command -v adb >/dev/null 2>&1 && adb get-state >/dev/null 2>&1; then
  BASE="/sdcard/Android/data/com.companion.local/files/models"
  adb shell mkdir -p "$BASE/vad" "$BASE/stt/whisper-tiny" "$BASE/tts/kokoro"
  echo "Phone directories ready at $BASE"
  echo "Drop your ${model.label} (.gguf) file into $PROJECT_DIR/models and run: adb push $PROJECT_DIR/models/* $BASE/"
else
  echo "Connect your Android phone with USB Debugging enabled to push model files automatically."
fi

echo "Done! Open $PROJECT_DIR in Android Studio and press Run."
`;
}
