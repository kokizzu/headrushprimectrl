.PHONY: toolchain-report android-build android-test android-install

toolchain-report:
	node scripts/toolchain-report.mjs

android-build:
	node scripts/android-gradle.mjs assembleDebug

android-test:
	node scripts/android-gradle.mjs testDebugUnitTest

android-install:
	node scripts/android-install.mjs
