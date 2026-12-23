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
