.PHONY: repo-state repo-stage repo-review repo-review-file repo-review-diff repo-review-critical repo-review-maintenance repo-review-automation repo-review-docs repo-review-make repo-review-android-ui repo-review-prime-api repo-review-browser repo-readme-screenshots repo-commit repo-push

repo-state:
	node scripts/repo-state.mjs

repo-stage:
	node scripts/repo-publish.mjs stage

repo-review:
	node scripts/repo-publish.mjs review

repo-review-file:
	node scripts/repo-publish.mjs review-file $(FILE)

repo-review-diff:
	node scripts/repo-publish.mjs review-diff

repo-review-critical:
	node scripts/repo-publish.mjs review-files android/app/src/main/java/dev/kokizzu/headrushprime/MainActivity.kt android/app/src/main/java/dev/kokizzu/headrushprime/domain/PitchRecallCoordinator.kt android/app/src/main/java/dev/kokizzu/headrushprime/remote/PrimeRemoteClient.kt android/app/src/test/java/dev/kokizzu/headrushprime/domain/PitchRecallCoordinatorTest.kt android/app/src/test/java/dev/kokizzu/headrushprime/remote/PrimeRemoteClientTest.kt

repo-review-maintenance:
	node scripts/repo-publish.mjs review-files GOAL.md make/android.mk make/repo.mk scripts/android-verify-startup.mjs

repo-review-automation:
	node scripts/repo-publish.mjs review-files scripts/android-live-ui-verify.mjs scripts/repo-publish.mjs

repo-review-docs:
	node scripts/repo-publish.mjs review-files GOAL.md README.md

repo-review-make:
	node scripts/repo-publish.mjs review-files make/repo.mk

repo-review-android-ui:
	node scripts/repo-publish.mjs review-files android/app/src/main/java/dev/kokizzu/headrushprime/MainActivity.kt scripts/android-live-ui-verify.mjs

repo-review-prime-api:
	node scripts/repo-publish.mjs review-files make/web.mk scripts/prime-report.mjs scripts/web-operation.mjs scripts/web-verify-dsharp.mjs scripts/web-verify-latches.mjs

repo-review-browser:
	node scripts/repo-publish.mjs review-files web/app.js web/prime-api.mjs web/prime-api.test.mjs

repo-readme-screenshots: android-ui-snapshot
	node scripts/readme-screenshots.mjs

repo-commit:
	node scripts/repo-publish.mjs commit $(MSG)

repo-push:
	node scripts/repo-publish.mjs push
