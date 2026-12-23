# Self-hosted theme and storefront acceptance — 2026-12-23

Browser Use targeted only the existing `jiffoo-plugin-life-1222` Compose project on loopback HTTPS port 18446. Admin and Shop used `admin.localhost` and `shop.localhost`, respectively. The canonical project on 18445 was not used. The isolated API replicas targeted their own `jiffoo_core_test` PostgreSQL database and Compose volume. The existing Admin session was reused.

Shared dev baseline: `a4331344d7542d9c091a74aca38d04e23db91f97`, a descendant of the requested `15e73f279387aa18468bdabae5594d4f91667fb0`. Running image identities:

| Service | Image ID | OCI revision |
| --- | --- | --- |
| API, both replicas | `sha256:b59d6469de8844f53890b95a3b7c1cc906d5786ed4b9672c44312a7d31f455ae` | `24451927d29809951feecad5cc5873fbe6f1798b` |
| Admin | `sha256:6b5b55c0a4da8ddba9c9bcaa51bc6e53427af4a7aade52d9a9bb9eddafb43781` | Not labeled |
| Shop | `sha256:0c6edebbfd4c5a4fe6b0375a5d975e7f37767d3b178051a2912f178834a920f9` | `6addbdf6705bf5ebc617451a2909435abf01e1a8` |

Live results attach to these images; the source regression verdict attaches to the shared worktree inputs. Before the browser writes, the isolated database and the separate verification database matched all 52 Core migration names and raw SQL SHA-256 values. The LF manifest from `20260922000000_baseline` through `20261220161137_order_attribution` is `d5270b261030b5cffe852b5ba6aae105237432fb73f9f251238b774658592c04`. Prisma reported no difference for either database. The verification database preflight held the repository's exclusive PostgreSQL and Redis port locks and pinned PostgreSQL system identifier `7721988844829777961`.

| Capability | Browser evidence and limits |
| --- | --- |
| Discovery and built-ins | Admin Themes tabs showed active Default Shop and Default Admin, both 2.0.1/Builtin, and no other packages. Default Admin has no adjustable settings and no home layout editor. |
| Preview | The active Shop card supplies a schematic token preview; View in store links to the live, active storefront. There is no separate inactive-theme or unsaved-draft storefront preview. |
| Upload, compatibility and switching | Upload describes data-only ZIPs, explicitly requires unsigned trust, and disables Install with no selection. The current installer classifies every uploaded theme as unsigned; the repository browser fixtures use that path. No install, alternate activation, theme switch, or prior-theme restoration was attempted under the no-unsigned-install requirement. |
| Appearance and content | Default Shop declares no package settings. The built-in editor exposes eight section types: announcement, hero, carousel, categories, product grid, image with text, text block, and features. Existing shop name matched between Admin Settings and the Shop header; logo upload and other branding changes were not exercised. |
| Persistence and recovery | Saved localized text in a Text block. The active Shop showed the exact text after reload, and Admin showed the saved block after an independent reload. Restore previous configuration removed the block on Shop reload. The same restore operation returned a preliminary product-grid title edit to its original value. PostgreSQL showed active pointers unchanged and Default Shop revision 4 with the original empty override; historical QA values remain in the normal revision history. |
| Locale, navigation and responsiveness | English desktop showed “Theme acceptance QA”; switching to simplified Chinese showed “主题验收样本”. At 390 × 844 the responsive menu exposed navigation, search and language selection; choosing traditional Chinese displayed “佈景驗收樣本”. The traditional Chinese All Products link opened the matching localized page. Viewport override was cleared. |
| Assets and failure handling | The Shop stylesheet referenced by the live page returned HTTP 200 as CSS. Built-in content and responsive layout rendered; packaged image/font loading and unavailable/corrupt package handling require a different fixture for browser coverage. Existing API regressions cover real HTTP ZIP rejection and immutable image/font serving, missing/corrupt blobs, and activation compatibility. |

No reproducible in-scope product defect required a code change or a new test. The preliminary product-grid title did not render in the empty fixture; the independent Text block isolated content rendering without altering catalog data. The existing implementation provides declarative package settings and bounded homepage editing. There is no theme marketplace, arbitrary theme code, or signed-theme upload workflow in this line.

Certifying selection: API theme runtime, ZIP/asset HTTP, startup fallback and validator suites; Admin theme listing, active theme and role boundary suites; Shop rendering, pages and font suites. The gate output records the executed set. Automated test fixtures are local to the existing verification database; they are not package installations into the browser environment.

## Approved unsigned QA package follow-up

The product owner authorized project-owned unsigned QA themes in the existing isolated project on 18446. Source baseline: `452e71faaae0d4b0a280f862ebf7ce4f4748d337`. The existing containers were restarted without initializing or migrating the runtime database. API and Shop image IDs matched the earlier record. The existing Admin session was reused. The isolated and dedicated verification databases matched the 52 committed migration names and hashes; the isolated Prisma diff was empty before and after the browser writes.

The ZIPs were generated locally by [the existing fixture builder](../e2e/theme-package.ts) from the tracked [Shop manifest](../e2e/fixtures/themes/test-shop-theme/theme.json) and [Admin manifest](../e2e/fixtures/themes/test-admin-theme/theme.json). The latest source commit affecting the builder and its fixture inputs was `24b3a07f1204c4845cc4458331a715c66fc2db12`. Each manifest declares version 1.0.0 and schemaVersion 2. The table fingerprints the exact ZIPs submitted, including ZIP metadata.

| Fixture | ZIP SHA-256 | Manifest SHA-256 and entries |
| --- | --- | --- |
| `e2e-shop-theme`, target Shop, `themePackage()` | `e1077de886e81400fc39872a04a3bd969a6cf9396380b01b5d66ee4f7900dcb0` | `4b67732c1d4f1ca97f9ad8149d1c65f489354b7d5086d12cc19b41bce64ef4a0`; adds a localized hero image descriptor and packages `assets/hero.png`. |
| `e2e-admin-theme`, target Admin, `adminThemePackage(true)` | `6cd47ed4e196125724f838539f78234ff31e61709bd610205415dcc2e8d5ee54` | `d42c346ff0684f3760b8e7e7697767cc1a2e8d58b7d54ab5f47913a7a1bfe987`; includes built-in dark tokens, `assets/logo.png`, `assets/login.png`, `fonts/outfit.woff2`, and `LICENSE`. |
| Rejection fixture, `themePackage(true)` | `103b41da17c1e4cc06b7a5e17b9d229315f8ce7ef2093c746a9976939d51f4f1` | Same Shop manifest and image, plus the builder's forbidden `scripts/run.js` fixture entry. Rejected before installation. |

| Capability | Evidence |
| --- | --- |
| Unsigned admission and compatibility | Normal Admin file chooser: Install remained disabled after file selection until the merchant trust checkbox was checked. Both valid packages appeared under their matching target, labeled Uploaded / unsigned. The Shop package remained inactive until explicitly activated. |
| Actual Shop rendering | The active package rendered “Theme launch”, the Browse products link, and “Theme hero”. The browser decoded the image at 42 px natural width; the optimizer URL referenced the exact submitted package hash. |
| Configuration and switching | Saved “Package acceptance QA” under Hero heading and saw it in Shop after reload. Restore previous theme returned to Default Shop and removed the QA heading. Activating the QA theme again restored the saved heading. Restore previous configuration brought back “Theme launch”, including after Shop reload. |
| Invalid package and missing asset | Admin showed “Executable or unsupported package entry: scripts/run.js”. The already active QA theme and configured heading remained functional after the failed upload and a Shop reload. A read-only request for an absent image under the installed hash returned 404 with no-store. Image/font endpoints returned 200, correct media types, strong ETags and immutable caching. Existing regression tests cover known-package corruption and missing blobs without damaging the live fixture. |
| Font and other package assets | Activating the Admin fixture displayed its 64 px decoded Store logo. The computed body font included “E2E Outfit”; browser resource inventory recorded the hash-addressed WOFF2 from the generated font-face rule. The login background asset returned image/png over its normal route; rendering on a signed-out screen was not exercised. Arbitrary packaged stylesheets are unsupported; Core generates styles from manifest tokens. |
| Final state | Browser restored Default Admin and Default Shop. PostgreSQL confirmed both original active slugs and Default Shop revision 4 with unchanged empty overrides. The QA Shop configuration returned to the manifest heading at revision 2. The two authorized packages remain installed and inactive. |

No reproducible product defect required a code change or new test. Certifying selection: the existing API runtime, HTTP package/asset and manifest validator suites; Admin theme listing and active theme; Shop rendering and font suites. The canonical environment and previously accepted commercial flows were left untouched.
