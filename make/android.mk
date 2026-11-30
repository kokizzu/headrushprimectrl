.PHONY: toolchain-report android-build android-test

toolchain-report:
	node scripts/toolchain-report.mjs

android-build:
	node scripts/android-gradle.mjs assembleDebug

android-test:
	node scripts/android-gradle.mjs testDebugUnitTest
