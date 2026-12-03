# Browser layout acceptance

Reviewed trunk `3218b50c3822ec31b6002ab465fc1428dd9ddae5`. Layout finding
resolved on the tested Chromium engine.

## Reproduction and repair

The first runnable baseline executed 10 browser cases. Five passed, five
failed, and zero skipped. With balances and weights expanded at 320 and
390 px, both document and body measured 689 px. Expanded history at 320 px
also measured 689 px for both. The 1440 px case had a 1440 px document and a
1120 px body. Two fixture wallet cases timed out with disabled fields after
emitting account changes before the asynchronous connection completed.

The narrow status grid now constrains its tracks and wraps long values,
including the full safe hash and release commit. An intermediate run with
that fix exposed overflow from the wallet deployment address (446 px at
both narrow widths) and the expanded history gap entries (501 px at both
narrow widths). The final styles wrap both and constrain wallet field
tracks. The long fixture name and 196-character demo URL already wrap in
entry cards and are covered by the width checks. Wide balance, weight and
history tables scroll inside labeled, keyboard-focusable regions. The stock
visibility toggle retains focus when its table updates.

## Final browser evidence

The strict Chromium run executed 15 cases. All 15 passed, with zero failed
and zero skipped. A separate strict run with a missing executable path
exited 1 and identified the missing Chromium executable with `ENOENT`.

Playwright Core 1.65.2 drove Chromium 158.0.8127.0 (the
`@sparticuz/chromium@158.0.0` headless shell) at a 900 CSS px viewport height.
The standard Chrome for Testing shell failed before page load because
required system libraries, including `libatk-1.0.so.0`, were unavailable.
The compatible shell was supplied through `ROSTER_CHROMIUM_EXECUTABLE`.
Both exports came from the production exporter and ran from
`/ipfs/clean/` and `/ipfs/fixture/` on loopback. RPC responses and wallet
events came from local test fixtures.

| View | Viewport/document/body at 320 px | At 390 px | At 1440 px |
| --- | --- | --- | --- |
| Clean, awaiting deployment | 320/320/320 | 390/390/390 | 1440/1440/1120 |
| Fixture, entries and safe hash | 320/320/320 | 390/390/390 | 1440/1440/1120 |
| Fixture, expanded balances and weights | 320/320/320 | 390/390/390 | 1440/1440/1120 |
| Fixture, expanded Transfer history | 320/320/320 | 390/390/390 | 1440/1440/1120 |

Widths are CSS pixels. Document and body measurements are scroll widths.
At each width the body scroll width matched its client width, including the
70 rem body cap on desktop. The clean 320 px state after wallet connection
also measured 320/320/320 with all twelve fieldsets disabled.

The clean export returned HTTP 404 for its missing `imd-deployment.json`
and Chromium logged the matching failed-resource console error on each
clean navigation. Across the clean and fixture cases there were zero
unexpected console warnings or errors, resource failures, uncaught page
errors, dialogs, or content security policy violations. All four
disclosures appeared on both exports. Keyboard checks covered visible
navigation focus, Enter activation, retained focus on the balance toggle,
Tab access to its table region, and horizontal arrow scrolling where the
history region exceeded its available width.

The wallet suite checked review and independently encoded destination,
selector and calldata for all twelve actions, as well as pause and access
restrictions, rejection, safe-block changes, and safe receipt inclusion
and orphaning. The history cases each observed 274 fixture log requests
including retries and verified deduplication, gap reporting and pinning.

## Offline regressions

The target check passed all 17 tests. The additional wallet, binding,
history, export inventory and site-library regression run passed all 178
tests. Both runs had zero failures and zero skips.

## Scope

Browser results cover this Chromium build with fixture wallet and RPC
traffic. Live Base deployment and RPC behavior, real wallet providers,
other engines and physical mobile devices were outside this layout run.
