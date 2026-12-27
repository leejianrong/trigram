.DEFAULT_GOAL := help
.PHONY: help install hooks check

help: ## List targets
	@grep -E '^[a-z-]+:.*##' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  %-10s %s\n", $$1, $$2}'

install: ## Install dependencies (frozen to the lockfile)
	npm ci

hooks: ## Install the pre-push hook
	./scripts/install-hooks.sh

check: ## Lint, typecheck, unit tests (same as the pre-push hook)
	npm run check
