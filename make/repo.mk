.PHONY: repo-state repo-stage repo-review repo-review-file repo-review-diff repo-review-critical repo-review-maintenance repo-review-automation repo-commit repo-push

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

repo-commit:
	node scripts/repo-publish.mjs commit

repo-push:
	node scripts/repo-publish.mjs push
