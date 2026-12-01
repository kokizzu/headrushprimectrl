.PHONY: web-test web-serve web-open web-restart-plan web-restart web-check-prime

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
