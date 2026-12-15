## Stax Development Standards

### Product philosophy

Stax is a local-first, privacy-focused browser organization extension that replaces traditional bookmarking workflows and integrates collections, tab management, snoozing, search and intelligent resource discovery.

### Development requirements

- Inspect existing implementations before introducing new code.
- Reuse existing components, design tokens, utilities and services.
- Preserve existing UI/UX conventions and recently implemented improvements.
- Keep functionality modular without unnecessary architectural complexity.
- Prefer native browser APIs when suitable.
- Verify browser API compatibility rather than assuming all Chromium browsers behave identically.
- Minimize permissions and request optional permissions only when necessary.
- Do not introduce required external services, telemetry, accounts or subscriptions.
- Prefer deterministic local algorithms over AI when they adequately solve the problem.
- Keep optional AI functionality isolated from core functionality.
- Avoid unnecessary dependencies and bundle size increases.

### Data integrity

- Never silently delete user data.
- Never modify or delete native browser bookmarks without explicit authorization.
- Validate imported data before persistence.
- Make migrations versioned, repeatable and recoverable.
- Maintain stable resource identifiers.
- Preserve existing collection structures during upgrades.
- Handle failures without leaving partially migrated or corrupted data.
- Provide undo or recovery for destructive bulk operations.

### Security and privacy

- Treat webpage content and imported data as untrusted.
- Prevent cross-site scripting and unsafe HTML rendering.
- Validate extension messages and privileged actions.
- Avoid exposing sensitive browsing information unnecessarily.
- Do not transmit browsing data to external services without informed user consent.
- Do not execute remotely hosted application code.
- Protect external integrations with explicit authorization and appropriate access controls.

### Performance

- Avoid unnecessary background processing.
- Account for Manifest V3 service worker suspension and restart.
- Use efficient indexing and querying for large libraries.
- Avoid repeatedly processing unchanged data.
- Keep initial extension loading fast.
- Test performance with realistically large bookmark collections.

### Testing and release management

For each implementation phase:

1. Inspect existing relevant functionality.
2. Establish the current test and build baseline.
3. Identify dependencies, risks and necessary changes.
4. Implement the requested functionality.
5. Add appropriate automated tests.
6. Run existing and new tests.
7. Run build, type checking and linting where available.
8. Test the unpacked extension in actual browsers where possible.
9. Verify compatibility with existing user data.
10. Document implementation decisions and limitations.
11. Report any unresolved issues.

Do not publish, deploy, merge or push without authorization.

Avoid unrelated refactoring, feature expansion or cosmetic changes during a focused implementation phase.

Do not claim functionality has been verified in a browser unless actual browser testing was performed.

### Completion report

At the end of every phase, provide:

- Features implemented.
- Existing functionality reused.
- Files and architectural components changed.
- Storage and migration changes.
- Permission changes.
- Automated test results.
- Actual browser testing results.
- Performance and security considerations.
- Known limitations and unresolved issues.
- Recommended next step.

Distinguish release-blocking problems from minor, nonblocking improvements.
