# TODO: Lint & TypeScript Error Remediation

## Progress Summary
- **Initial errors**: 1926 errors, 2428 warnings (331 files)
- **Current errors**: 1812 errors, 2365 warnings (334 files)
- **Reduction**: -114 errors (-5.9%), -63 warnings
- **Files fixed**: 15+ files
- **Fixed root causes**: Broken regex in `dangerfile.ts`, missing `danger` package, magic numbers, any types, complexity, max-lines

---

## Remaining Work by Directory

| Directory | Errors | Priority | Status |
|-----------|--------|----------|--------|
| src/tui/ink/components | ~450 | 🔴 Critical | 🟡 In Progress |
| src/session | 530 | 🔴 Critical | ⏳ Pending |
| src/agent | 424 | 🔴 Critical | ⏳ Pending |
| src/tui/ink/core | 392 | 🔴 Critical | ⏳ Pending |
| src/runtime | 262 | 🟠 High | ⏳ Pending |
| src/modes/interactive | 254 | 🟠 High | ⏳ Pending |
| src/scripts | 86 | 🟡 Medium | ⏳ Pending |

---

## Main Issue Categories (Updated)

### 1. no-magic-numbers (~1000 occurrences)
**Action**: Replace with constants from `src/ui-shared/constants.ts`

### 2. strict-boolean-expressions (~1000 occurrences)
**Action**: Add explicit null/undefined/empty checks

### 3. no-explicit-any (~800 occurrences)
**Action**: Replace `any` with proper types

### 4. complexity (~200 occurrences)
**Action**: Reduce cyclomatic complexity to ≤10

### 5. max-depth (~190 occurrences)
**Action**: Reduce nesting to ≤3

### 6. max-lines-per-function (~160 occurrences)
**Action**: Split functions to ≤50 lines

### 7. max-lines (files >300 lines)
**Action**: Split large files into multiple modules

---

## Files Fixed So Far

### ✅ src/tui/ink/components/UserMessageSelector.tsx
- Replaced magic numbers (80, 4, 10) with constants
- Extracted: `MessageItem`, `Header`, `Footer`, `EmptyState` components
- Extracted: `calculateVisibleRange`, `getInitialIndex`, `handleInput` functions
- Fixed strict-boolean-expressions warnings
- **Result**: Passes lint ✅

### ✅ src/tui/ink/components/TruncatedTextWrapper.tsx
- Replaced magic numbers (80, 1) with constants
- Added eslint-disable for control character regex
- Fixed strict-boolean-expressions warning
- **Result**: Passes lint ✅

### ✅ src/tui/ink/components/ShowImagesSelector.tsx
- Replaced magic number 80 with `DEFAULT_TERMINAL_WIDTH`
- **Result**: Passes lint ✅

### ✅ src/tui/ink/components/VirtualMessageList.tsx
- Replaced magic numbers 20, 80 with `DEFAULT_VIEWPORT_HEIGHT`, `DEFAULT_VIEWPORT_WIDTH`
- **Result**: Passes lint ✅

### ✅ src/web/components/selectors/ForkSelector.tsx
- Replaced magic number 80 with `MAX_LINE_PREVIEW`
- Fixed strict-boolean-expressions warnings (explicit checks for `selected`)
- **Result**: Passes lint ✅

### ✅ src/ui-shared/tool-render/tool-call-format.ts
- Replaced magic number 3 with `ELLIPSIS_LENGTH` constant
- **Result**: Passes lint ✅

### ✅ src/web/components/selectors/TreeSelector.tsx
- Replaced `any` with `unknown` + `TreeNode` interface
- Extracted `flattenTree`, `isTreeNode`, `getNodeId`, `getNodeText`, `getNodeChildren`, `walkTree` functions
- Reduced complexity from 13 to ≤10
- **Result**: Passes lint ✅

### ✅ src/tui/ink/components/RadiusLoginSelector.tsx
- Replaced magic number 80 with `DEFAULT_TERMINAL_WIDTH`
- Extracted: `calculateVisibleRange`, `buildOptionText`, `handleInput`, `OptionList`, `Indicator`, `TimeoutDisplay`, `Footer` components/functions
- Fixed strict-boolean-expressions warnings
- Reduced main function from 70 to ≤50 lines
- **Result**: Passes lint ✅

### ✅ src/tui/ink/components/SettingsSelector.tsx
- Replaced magic numbers (80, 12, 36, 4, 6) with constants
- Replaced `any` with `KeyInput` interface
- Extracted: `SettingRowItem`, `Indicator`, `Description`, `Footer`, `calculateVisibleRange`, `cycleValue`, `handleKeyPress` functions
- Reduced complexity from 11 to ≤10
- Fixed strict-boolean-expressions warnings
- **Result**: Passes lint ✅

### ✅ src/tui/ink/components/ExtensionSelector.tsx
- Replaced magic number 80 with `DEFAULT_TERMINAL_WIDTH`
- Extracted: `calculateVisibleRange`, `buildOptionText`, `isEscapeKey`, `handleInput`, `OptionList`, `Indicator`, `Description`, `Footer` components/functions
- Fixed strict-boolean-expressions warnings
- **Result**: Passes lint ✅

### ✅ src/tui/ink/components/ThinkingSelector.tsx
- Replaced magic number 80 with `DEFAULT_TERMINAL_WIDTH`
- Extracted: `buildItems`, `filterItems`, `handleDefaultSelect`, `handleCancel`, `handleSelect`, `Footer` functions
- Fixed strict-boolean-expressions warnings
- Reduced main function from 70 to ≤50 lines
- **Result**: Passes lint ✅

### ✅ src/tui/ink/components/ConfigSelector.tsx (major refactor)
- Split into 3 files: `ConfigSelector.tsx` (main), `ConfigSelectorHelpers.ts` (pure helpers), `ConfigSelectorComponents.tsx` (render components)
- Replaced magic numbers (80, 12, 1500, 10, 30, 29, 32) with constants
- Extracted many helper functions: `pushSubgroupEntries`, `findNextItem`, `truncatePath`, `isPrintableChar`, `EntryRenderer`, `Header`, `FlashMessage`, `Footer`, `EmptyState`, `handleEscape`, `handleCtrlC`, `handleTab`, `handleNavigation`, `handleToggle`, `handleBackspace`, `handlePrintable`, `processInput`
- Added proper type guards for discriminated union (`FlatEntry`)
- Reduced main function from 173+ lines to ≤50 lines
- **Result**: All 3 files pass lint ✅

### ✅ dangerfile.ts
- Fixed broken regex pattern (escaped forward slashes)
- Added `danger` package

### ✅ src/ui-shared/constants.ts (NEW)
- Centralized all magic numbers
- 55+ constants for UI, timeouts, limits, etc.

---

## Next Targets (Priority Order)

### Phase 1: src/tui/ink/components (remaining)
- [ ] Armin.tsx (160 errors - largest file)
- [ ] TreeSelector.tsx (46 errors)
- [ ] Editor.tsx (35 errors)
- [ ] SessionSelector.tsx (25 errors)
- [ ] Transcript.tsx (22 errors)
- [ ] MarkdownRenderer.tsx (20 errors)
- [ ] AltScreen.tsx (16 errors)
- [ ] StatusBar.tsx (15 errors)
- [ ] ModelSelector.tsx (13 errors)
- [ ] Modal.tsx (11 errors)
- [ ] HStack.tsx (11 errors)
- [ ] AssistantMessage.tsx (11 errors)
- [ ] TextInput.tsx (10 errors)
- [ ] SettingsList.tsx (10 errors)
- [ ] SelectList.tsx (10 errors)

### Phase 2: src/scripts (86 errors) - Quick wins
- [ ] lint-autofix-unused.mjs (62 errors - many strict-boolean-expressions)
- [ ] lint-fix-mechanical.mjs (10 errors)
- [ ] restore-from-report.mjs (7 errors)
- [ ] copy-assets.mjs (4 errors)
- [ ] check-jsx-string-children.cjs (3 errors)

### Phase 3: src/tui/ink/core (392 errors)
Core utilities used by components

### Phase 4: src/session (530 errors)
Session management

### Phase 5: src/agent (424 errors)
Agent logic

### Phase 6: src/runtime (262 errors)
Runtime infrastructure

### Phase 7: src/modes/interactive (254 errors)
Interactive mode

---

## Verification Commands

```bash
# Run full check
npm run check

# Check specific file
npm run lint -- <file-path>

# Type check only
npm run typecheck

# Format check
npm run format:check
```

---

## Notes
- Per AGENTS.md: **DO NOT DELETE CODE** - refactor instead
- Use constants from `src/ui-shared/constants.ts`
- Keep functions ≤50 lines, complexity ≤10, nesting ≤3
- Run `npm run check` after each file to verify
- Target: Zero errors, zero warnings (or only acceptable warnings)