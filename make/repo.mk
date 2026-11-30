.PHONY: repo-state repo-stage repo-review repo-review-file repo-review-diff repo-review-critical repo-review-maintenance repo-commit repo-push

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
	node scripts/repo-publish.mjs review-files android/app/src/main/java/dev/kokizzu/headrushprime/MainActivity.kt android/app/src/main/java/dev/kokizzu/headrushprime/domain/PitchScenePlanBuilder.kt android/app/src/main/java/dev/kokizzu/headrushprime/domain/SceneOverwriteService.kt android/app/src/main/java/dev/kokizzu/headrushprime/remote/PrimeRemoteClient.kt android/app/src/test/java/dev/kokizzu/headrushprime/domain/PitchScenePlanBuilderTest.kt android/app/src/test/java/dev/kokizzu/headrushprime/domain/SceneOverwriteServiceTest.kt android/app/src/test/java/dev/kokizzu/headrushprime/remote/PrimeRemoteClientTest.kt

repo-review-maintenance:
	node scripts/repo-publish.mjs review-files android/app/src/main/java/dev/kokizzu/headrushprime/domain/PitchScenePlanBuilder.kt android/app/src/main/java/dev/kokizzu/headrushprime/domain/SceneOverwriteService.kt android/app/src/main/java/dev/kokizzu/headrushprime/data/SceneBackupFileStore.kt android/app/src/test/java/dev/kokizzu/headrushprime/domain/PitchScenePlanBuilderTest.kt android/app/src/test/java/dev/kokizzu/headrushprime/domain/SceneOverwriteServiceTest.kt

repo-commit:
	node scripts/repo-publish.mjs commit

repo-push:
	node scripts/repo-publish.mjs push
