.PHONY: web-test web-serve web-open web-restart-plan web-restart web-check-prime web-verify-dsharp web-verify-latches web-backup-list web-overwrite-preview web-overwrite-preview-root-a web-operation-apply web-restore-preview web-restore-apply

web-test:
	node scripts/web-test.mjs

web-serve:
	node scripts/web-server.mjs

web-open:
	node scripts/web-open.mjs

web-restart-plan:
	node scripts/web-restart.mjs plan

web-restart:
	node scripts/web-restart.mjs apply

web-check-prime:
	node scripts/prime-report.mjs

web-verify-dsharp:
	node scripts/web-verify-dsharp.mjs

web-verify-latches:
	node scripts/web-verify-latches.mjs

web-backup-list:
	node scripts/web-operation.mjs list

web-overwrite-preview:
	node scripts/web-operation.mjs preview

web-overwrite-preview-root-a:
	node scripts/web-operation.mjs preview A

web-operation-apply:
	node scripts/web-operation.mjs apply

web-restore-preview:
	node scripts/web-operation.mjs restore-preview $(BACKUP_ID)

web-restore-apply:
	node scripts/web-operation.mjs restore-apply
