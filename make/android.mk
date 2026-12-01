.PHONY: toolchain-report android-build android-test android-install android-verify-startup android-live-ui-verify android-ui-snapshot

toolchain-report:
	node scripts/toolchain-report.mjs

android-build:
	node scripts/android-gradle.mjs assembleDebug

android-test:
	node scripts/android-gradle.mjs testDebugUnitTest

android-install:
	node scripts/android-install.mjs

android-verify-startup:
	node scripts/android-verify-startup.mjs

android-live-ui-verify:
	node scripts/android-live-ui-verify.mjs

android-ui-snapshot:
	node scripts/android-ui-snapshot.mjs
