# Pull Request Template
**ORDER.md §16: Collaborative Review & Release**

---

## Description
<!-- What does this PR do? Link to issue if applicable. -->

## Type of Change
- [ ] Bug fix (non-breaking change fixing an issue)
- [ ] New feature (non-breaking change adding functionality)
- [ ] Breaking change (fix or feature causing existing behavior to change)
- [ ] Documentation update
- [ ] Refactor (no functional changes)
- [ ] Performance improvement
- [ ] Security fix
- [ ] Test improvement
- [ ] Chore / maintenance

## Scope
<!-- Which modules/files are affected? Per ORDER.md §5 SPEC 4-POINT -->
- **Goal**: 
- **Scope (files/modules)**: 
- **Assumptions & Risks**: 
- **Acceptance Criteria (verification commands)**: 

---

## Quality Checklist (Self-Score ≥90 Required)
*Per ORDER.md §15 Quality Gates*

### Mandatory (Must Pass)
- [ ] **Function size**: Business fn ≤20 lines, UI fn ≤50 lines
- [ ] **Complexity**: Cyclomatic ≤10, Nesting ≤3
- [ ] **Duplication**: No 5+ consecutive duplicate lines
- [ ] **Error handling**: 100% public API error handling
- [ ] **Input validation**: 100% external input validation
- [ ] **Secrets**: No hardcoded secrets, .env in .gitignore
- [ ] **Testable**: No direct DB/network in business logic
- [ ] **Coverage**: ≥80% statements/branches/functions/lines (CI-measured)
- [ ] **All tests pass**

### Security (ORDER.md §9)
- [ ] All external input validated (type, range, format, length)
- [ ] Parameterized queries / safe ORM
- [ ] No `eval`, `new Function`, insecure crypto
- [ ] AuthN + AuthZ for all protected operations
- [ ] No PII/credentials/secrets in logs
- [ ] JWT: verify signature, issuer, audience, expiry, algorithm allowlist
- [ ] Rate limiting implemented (per-user/IP/endpoint)
- [ ] CSRF + SSRF + IDOR + Broken Access Control prevention
- [ ] Dependency scanning (npm audit --audit-level=high)

### Architecture (ORDER.md §6)
- [ ] Module boundaries respected (no cross-module business logic imports)
- [ ] Dependency direction: API → Application → Domain ← Infrastructure
- [ ] Domain ≠ framework/HTTP/ORM
- [ ] Contracts immutable + versioned
- [ ] Cross-module via events/app facade only

### Data Integrity (ORDER.md §8)
- [ ] Transactions for ALL state mutations
- [ ] Idempotency keys for critical mutations
- [ ] Cache invalidation at right time (NEVER before DB commit)
- [ ] Zero-downtime migration pattern (Expand-and-Contract)

### Testing (ORDER.md §14)
- [ ] Unit tests for all public exports
- [ ] Every significant branch covered
- [ ] Cases: Normal, Edge, Boundary, Invalid, Null/undefined, Error paths
- [ ] Integration tests for cross-file data flow
- [ ] Invariant/property tests where applicable (balance ≥0, transfer preserves total, etc.)
- [ ] No tests just for coverage

### Observability (ORDER.md §11)
- [ ] Structured JSON logs with correlation IDs
- [ ] Metrics emitted (http_requests_total, http_request_duration_seconds, errors_total, business)
- [ ] Health checks reflect REAL state (/live, /ready, /db, /cache)
- [ ] PII redacted from logs

### Performance (ORDER.md §10)
- [ ] No N+1 queries
- [ ] No unnecessary O(n²) on large data
- [ ] No blocking I/O in async loops
- [ ] No unbounded cache
- [ ] No large allocations in loops
- [ ] Benchmark evidence if claiming improvement

---

## Security & Risks
<!-- Per ORDER.md §21 Final Report Axis 3 -->
- **Findings**: 
- **Remaining Risks**: 
- **Known Limitations**: 

---

## Verification Evidence
<!-- Per ORDER.md §21 Final Report Axis 3 -->
Commands run (with exit codes):
```bash
# Lint
npm run lint
# Exit code: 

# Type check
npm run typecheck
# Exit code: 

# Tests + coverage
npm run test:coverage
# Exit code: 

# Build
npm run build
# Exit code: 

# Security scan
npm audit --audit-level=high
# Exit code: 
```

Test/build results:
- [ ] All tests pass
- [ ] Coverage ≥80%
- [ ] No new warnings beyond accepted baseline

---

## Reviewer Focus Areas
<!-- Per ORDER.md §16 CODEOWNERS SLA: initial <24h, follow-up <12h, critical <4h -->
- [ ] Security review (if auth/payments/data changes)
- [ ] Architecture review (if module boundaries changed)
- [ ] Performance review (if hot path changed)
- [ ] Data integrity review (if DB schema/transactions changed)

---

## Screenshots / Logs
<!-- If UI changes or behavior visible -->

---

## Checklist Before Merge
- [ ] All CI checks pass
- [ ] No unresolved review comments
- [ ] Documentation updated (if needed)
- [ ] Changelog updated (if user-facing change)
- [ ] Version bumped (if release)
- [ ] Rollback plan ready (if production changes)

---

**Definition of Done** (ORDER.md §20): Task = DONE ONLY when ALL applicable met:
- Code implemented ✓
- Scope preserved ✓
- Existing behavior preserved ✓
- Code review + diff review complete ✓
- Unit tests pass ✓
- Integration tests pass ✓
- Regression tests pass ✓
- Security review pass (when applicable) ✓
- Data integrity verified (when applicable) ✓
- Performance benchmark met (when required) ✓
- No new warnings beyond accepted baseline ✓
- No critical issues ✓
- Documentation updated (when needed) ✓
- Build + artifact verified ✓
- Staging deployment verified (when task requires release) ✓
- Rollback plan ready (when production changes) ✓
- Merge/deploy ONLY when authorized ✓