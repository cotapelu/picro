# Makefile
# ORDER.md §15: make quality target runs all checks
# Per AGENTS.md: Pre-commit (husky): lint, type-check, test --coverage
# CI (GitHub Actions): lint, type-check, test --coverage (≥80%), security scan

.PHONY: help quality lint typecheck test test-coverage build audit audit-any clean install

# Default target
help:
	@echo "Available targets:"
	@echo "  make quality      - Run all quality gates (lint + typecheck + test + coverage + audit + build)"
	@echo "  make lint         - Run ESLint"
	@echo "  make lint-fix     - Run ESLint with auto-fix"
	@echo "  make typecheck    - Run TypeScript type checking"
	@echo "  make test         - Run tests (watch mode)"
	@echo "  make test-coverage - Run tests with coverage (≥80% gate)"
	@echo "  make build        - Build production artifact"
	@echo "  make audit        - Run security audit (npm audit)"
	@echo "  make audit-any    - Run no-explicit-any ratchet audit"
	@echo "  make clean        - Clean build artifacts"
	@echo "  make install      - Install dependencies"

# Quality gate - runs all checks (ORDER.md §15)
quality: lint typecheck test-coverage audit audit-any build
	@echo "✅ All quality gates passed!"

# Lint
lint:
	npm run lint

lint-fix:
	npm run lint:fix

# Type check
typecheck:
	npm run typecheck

# Tests
test:
	npm run test:watch

test-coverage:
	npm run test:coverage

# Build
build:
	npm run build

# Security audit
audit:
	npm audit --audit-level=high

# no-explicit-any ratchet audit (baseline in scripts/check-no-explicit-any.cjs)
audit-any:
	npm run audit:any

# Clean
clean:
	rm -rf dist coverage

# Install
install:
	npm ci

# CI simulation (run locally what CI does)
ci: quality
	@echo "✅ CI simulation complete"

# Pre-commit simulation
precommit: lint typecheck
	@echo "✅ Pre-commit checks passed"

# Development workflow
dev: install
	npm run dev

# Release preparation
release-check: quality
	@echo "✅ Ready for release"