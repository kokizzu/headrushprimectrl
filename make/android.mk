.PHONY: toolchain-report android-build android-test android-install android-verify-startup android-live-ui-verify android-ui-snapshot android-setlist-final-create android-setlist-final-twc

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

android-setlist-final-create:
	node scripts/android-setlist-ui-smoke.mjs --create-final-lists

android-setlist-final-twc:
	node scripts/android-setlist-ui-smoke.mjs --create-final-lists --twc-only
