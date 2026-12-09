# Changelog

## [0.2.0](https://github.com/michaeljauk/turnierwand/compare/turnierwand-v0.1.0...turnierwand-v0.2.0) (2026-12-09)


### ⚠ BREAKING CHANGES

* rename project from turnierly to turnierwand ([#8](https://github.com/michaeljauk/turnierwand/issues/8))

### Features

* **admin:** match-day readiness check in the organiser overview ([#40](https://github.com/michaeljauk/turnierwand/issues/40)) ([f3706a5](https://github.com/michaeljauk/turnierwand/commit/f3706a589cb971391af482433f0d88add006205b))
* **admin:** move a match to a slot with a preview, swap or insert, and undo ([#46](https://github.com/michaeljauk/turnierwand/issues/46)) ([08f9337](https://github.com/michaeljauk/turnierwand/commit/08f93372d9ad38b6b84f60c22543a4861c3d0545))
* **admin:** overview first for the tournament page, with one-tap result entry on the day ([#20](https://github.com/michaeljauk/turnierwand/issues/20)) ([3c75501](https://github.com/michaeljauk/turnierwand/commit/3c75501e37968fb6ffd70cccf039c10168d0fa9a))
* **admin:** use a tournament as a template for a new one ([#39](https://github.com/michaeljauk/turnierwand/issues/39)) ([f7f8a5b](https://github.com/michaeljauk/turnierwand/commit/f7f8a5bbbce909e1823ab07ab446b352dc7bb0d8))
* **auth:** add optional sign-in through an oidc provider with a group gate ([#11](https://github.com/michaeljauk/turnierwand/issues/11)) ([f456b4a](https://github.com/michaeljauk/turnierwand/commit/f456b4aa924af2ef610cb81045a10d1db270ae2c))
* **core:** add schedule, standings, brackets, final ranking and validation ([03e858a](https://github.com/michaeljauk/turnierwand/commit/03e858a9f602cc8ad09cc02800744945ab2b8dac))
* **fields:** name playing areas field, table or court per tournament ([#25](https://github.com/michaeljauk/turnierwand/issues/25)) ([20a048b](https://github.com/michaeljauk/turnierwand/commit/20a048b45bc57bd7cf3664f27f87e5ec8883df7a))
* **i18n:** read neutral match words for tables and courts ([#33](https://github.com/michaeljauk/turnierwand/issues/33)) ([2853b36](https://github.com/michaeljauk/turnierwand/commit/2853b368d7cd47e38bd730b3f6038e487496aaff))
* **overview:** list matches behind the next match of an idle field, one per field from three fields ([#26](https://github.com/michaeljauk/turnierwand/issues/26)) ([3bec888](https://github.com/michaeljauk/turnierwand/commit/3bec888f118ad6de41e61b3b952e3117bf988453))
* **plan:** show expected kick-off times when a tournament runs late ([#28](https://github.com/michaeljauk/turnierwand/issues/28)) ([bcace3b](https://github.com/michaeljauk/turnierwand/commit/bcace3b69cd5a5986992285f6ac75896d2fb496d))
* **room:** add tournament room, v1 api, live updates, passkey login and helper links ([38599b0](https://github.com/michaeljauk/turnierwand/commit/38599b0838070d36fc7d6ead2f995222c0597563))
* **tv:** read the hall view from the stands and keep every live match on screen ([#22](https://github.com/michaeljauk/turnierwand/issues/22)) ([f508a0b](https://github.com/michaeljauk/turnierwand/commit/f508a0bd4b321218cb4103a683f813b35851054d))
* **ui:** add a scoreboard landing and polish every page and the tv plan ([#13](https://github.com/michaeljauk/turnierwand/issues/13)) ([4d9d4c2](https://github.com/michaeljauk/turnierwand/commit/4d9d4c2444124f18a81cb52bf89f2d688f027d74))
* **ui:** add organiser wizard, helper entry, public plan, tv, print and embed ([9a7d4bf](https://github.com/michaeljauk/turnierwand/commit/9a7d4bf055fa2677339c5ac90e4f0e4f8ca57d03))
* **ui:** give turnierwand its scoreboard brand and fix phone and tv layouts ([#10](https://github.com/michaeljauk/turnierwand/issues/10)) ([256b08f](https://github.com/michaeljauk/turnierwand/commit/256b08ff8d8b42824d4b30c0f069de53a78927a1))
* **ui:** helper mode for field volunteers ([#18](https://github.com/michaeljauk/turnierwand/issues/18)) ([5c7f76c](https://github.com/michaeljauk/turnierwand/commit/5c7f76ced1fbbcc99f5e164fa51e0597dd3396da))
* **ui:** plain german texts and clear states for club volunteers ([#17](https://github.com/michaeljauk/turnierwand/issues/17)) ([0bc0756](https://github.com/michaeljauk/turnierwand/commit/0bc0756914cb3c3bc54897d1c780fd7a86a356b8))


### Bug fixes

* **admin:** keep the helper create form on a revoke and focus the label when the field choice goes ([#27](https://github.com/michaeljauk/turnierwand/issues/27)) ([f1fca64](https://github.com/michaeljauk/turnierwand/commit/f1fca64ae88363c83762ac1dd8faf706a8bc9b4e))
* **admin:** open the move sheet on a drop in a gap plan and word refused undos on their own ([#49](https://github.com/michaeljauk/turnierwand/issues/49)) ([7043d37](https://github.com/michaeljauk/turnierwand/commit/7043d37f2367950a9132be1435a6a4408a63c0e6))
* **admin:** refuse impossible calendar dates on create and updateDetails ([#42](https://github.com/michaeljauk/turnierwand/issues/42)) ([bc3c346](https://github.com/michaeljauk/turnierwand/commit/bc3c34649d8f4b699643155fc07fe606ca9f91a2))
* **admin:** save a typed score before Abpfiff ends the match ([#35](https://github.com/michaeljauk/turnierwand/issues/35)) ([206cdf9](https://github.com/michaeljauk/turnierwand/commit/206cdf92eded254426000fbb08fd774ec4af57b5))
* **admin:** send a retap of undo with the entry the failed first undo named ([#45](https://github.com/michaeljauk/turnierwand/issues/45)) ([6f882bb](https://github.com/michaeljauk/turnierwand/commit/6f882bbe70a6ee87b5bdefba8dbaa5d499a59414))
* **admin:** send each results row command with the version the row was drawn with ([#44](https://github.com/michaeljauk/turnierwand/issues/44)) ([fbc54bf](https://github.com/michaeljauk/turnierwand/commit/fbc54bf2845520964afcffb20cad8e943f486d1e))
* **admin:** show a busy results row and keep a score changed during the wait ([#41](https://github.com/michaeljauk/turnierwand/issues/41)) ([983d780](https://github.com/michaeljauk/turnierwand/commit/983d780f91ab21d097c121aecd5d6f8f9b369176))
* **admin:** show the picked slot after a drop and keep Enter on a radio from saving ([#50](https://github.com/michaeljauk/turnierwand/issues/50)) ([70915c7](https://github.com/michaeljauk/turnierwand/commit/70915c702383000bb3b77b0849617a709f35c2d2))
* **core:** normalize stored states, report extra matches and undecided knockouts ([66656ce](https://github.com/michaeljauk/turnierwand/commit/66656ced9a993331974e0d6763c89e68d86d02be))
* **core:** survive malformed stored states and cap tournament size ([2d6465a](https://github.com/michaeljauk/turnierwand/commit/2d6465a6a7755b82c1744043758a05ac6b9294f2))
* **deps:** update hono to 4.13.17 for five security advisories ([c270532](https://github.com/michaeljauk/turnierwand/commit/c2705325d7bad26aae2311f59ed42c046668da7f))
* **helper:** stop guessing undo targets after a discarded entry ([#7](https://github.com/michaeljauk/turnierwand/issues/7)) ([2b4dd9b](https://github.com/michaeljauk/turnierwand/commit/2b4dd9b478b85aef89b709992984a428b8557ceb))
* **i18n:** keep points as the scored column head in table tournaments ([#36](https://github.com/michaeljauk/turnierwand/issues/36)) ([4ce1de8](https://github.com/michaeljauk/turnierwand/commit/4ce1de8f891f62d52a63ac287471b8d28c83185f))
* neutral finish wording, resting tv lanes at the top, settings spacing ([#37](https://github.com/michaeljauk/turnierwand/issues/37)) ([1dd8768](https://github.com/michaeljauk/turnierwand/commit/1dd87687704ace634ea0742a4be50efec4ca7be9))
* **security:** close sockets on logout, revoke and draft, scope undo, add csp ([61fdc40](https://github.com/michaeljauk/turnierwand/commit/61fdc40eb1a0ab32db9c300cfe238dc36cc97dc5))
* **security:** close the ui review findings and make helper entries precise ([a5f0a14](https://github.com/michaeljauk/turnierwand/commit/a5f0a14613c46343cad81d0da7f2af0d419205eb))
* **teams:** rename a team after the plan exists, with undo and plain error texts ([#15](https://github.com/michaeljauk/turnierwand/issues/15)) ([a4ee5c1](https://github.com/michaeljauk/turnierwand/commit/a4ee5c11b78b8783b063e8f19bca073c80693f11))
* **test:** escape the project root in rerun triggers and anchor wrangler.jsonc ([#48](https://github.com/michaeljauk/turnierwand/issues/48)) ([f8347c1](https://github.com/michaeljauk/turnierwand/commit/f8347c198437bef936ce3af018dc8e20675f8523))
* **test:** hint at git fetch --unshallow in pre-push and anchor the migrations rerun trigger ([#47](https://github.com/michaeljauk/turnierwand/issues/47)) ([5ac185e](https://github.com/michaeljauk/turnierwand/commit/5ac185e9b9bc195da76611d57cd5ae741891f51b))
* **ui:** keep the move sheet scroll padding equal to the confirm block ([#54](https://github.com/michaeljauk/turnierwand/issues/54)) ([f854363](https://github.com/michaeljauk/turnierwand/commit/f8543636e5649cf6dc3182f8471a1903a081682d))
* **ui:** observe the border box of the move sheet confirm block ([#56](https://github.com/michaeljauk/turnierwand/issues/56)) ([e5ef017](https://github.com/michaeljauk/turnierwand/commit/e5ef017e71cbccae589f1403a1cf7ddebe086091))


### Performance

* make the pages fast from the start and measure web vitals ([#12](https://github.com/michaeljauk/turnierwand/issues/12)) ([fa778f8](https://github.com/michaeljauk/turnierwand/commit/fa778f8ccf0e3bba31bcc1a06ea2cb561ae9e587))


### Refactoring

* rename project from turnierly to turnierwand ([#8](https://github.com/michaeljauk/turnierwand/issues/8)) ([7dc41cc](https://github.com/michaeljauk/turnierwand/commit/7dc41cc37ef933e6467ed7e2513c72ae82ea1541))
