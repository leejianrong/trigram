.DEFAULT_GOAL := help
.PHONY: help install hooks check stack stack-down integration image image-optimizer chart release-check

help: ## List targets
	@grep -E '^[a-z-]+:.*##' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  %-10s %s\n", $$1, $$2}'

install: ## Install dependencies (frozen to the lockfile)
	npm ci

stack: ## Start local Postgres and Garage (podman or docker), settings in .stack.env
	./scripts/dev/stack.sh up

stack-down: ## Remove them
	./scripts/dev/stack.sh down

integration: ## Integration tests against the local stack (make stack first)
	set -a; . ./.stack.env; set +a; npm run test:integration

image: ## Build the server container image
	$${CONTAINER:-podman} build -t trigram:dev .

image-optimizer: ## Build the optimizer pod image
	$${CONTAINER:-podman} build --target optimizer -t trigram-optimizer:dev .

chart: ## Lint and schema-check the Helm chart (needs helm and kubeconform)
	./scripts/check-chart.sh

release-check: ## Check package.json and Chart.yaml versions agree (TAG=vX.Y.Z also checks the tag)
	node scripts/release-version.mjs $(TAG)

hooks: ## Install the pre-push hook
	./scripts/install-hooks.sh

check: ## Lint, typecheck, unit tests (same as the pre-push hook)
	npm run check
