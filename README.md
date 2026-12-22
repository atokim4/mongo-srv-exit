# mongo-srv-exit

Mongoose 8 apps can't get off the vulnerable MongoDB driver in GHSA-qmhq-mh7j-xr7c (CVE-2026-126837,
critical, 2026-12-08) with a minor or patch bump. The fix starts at `mongodb` 7.8.0 (no 6.x release has it as
of 2026-12-22), and the newest Mongoose 8 (8.24.15, released 2026-12-15) still pins `mongodb ~6.20.0`. The real
fixes are a major bump to Mongoose 9.12+ or forcing driver 7 under Mongoose 8. This repo measures both and
gives you the tools to take one:

| | what it does |
|---|---|
| `srv-repro` | localhost-only lab: a DNS stub plus two `mongod`s showing which driver versions follow a crafted SRV answer |
| `mongo-srv-doctor` | reads your lockfile and code and tells you whether you're affected, which parent pins the driver, and the cheapest safe route |
| override measurement | Mongoose 8.24.15's own test suite run against driver 7.x via `overrides`, with exact pass/fail counts |
| `mongoose9-codemod` | rewrites the Mongoose 8 → 9 breaking changes that can be fixed mechanically and lists everything else as `file:line` |

Nothing here talks to real DNS or a real cluster. The measured numbers below come from files in `results/`;
the advisory facts come from the GitHub advisory and the npm registry.

## The advisory in one paragraph

With `mongodb+srv://cluster.example.net`, the driver asks DNS for SRV records and connects to the hosts it gets
back. Drivers `>=3.3.3 <7.8.0` accept SRV targets that can point outside the expected domain, so whoever controls
the DNS answer can send your connection to a server they pick. 7.8.0 adds a host check. The workaround is
to skip SRV and use a plain `mongodb://host1,host2,host3/...` list.

## What I measured

Linux x64, Node 22.24.0, mongod 8.3.16 (mongodb-memory-server), everything on 127.0.0.1.

**Which drivers follow the crafted SRV target** (`results/repro.json`). Three crafted targets per driver:

| driver | crafted SRV → rogue server | honest SRV | host list |
|---|---|---|---|
| 6.20.0 (what Mongoose 8.24.15 installs) | connected 3/3 | ok | ok |
| 6.22.0 (published 2026-11-03, after 7.8.0) | connected 3/3 | ok | ok |
| 7.7.0 | connected 3/3 | ok | ok |
| 7.8.0, 7.10.1, 8.0.0 | refused 3/3 (`MongoAPIError: Invalid DNS host name`) | ok | ok |

As of 2026-12-22 no 6.x release has the fix, including the latest one.

**Who is exposed** (`results/download-census.json`): 64.2% of last week's 9,020,128 Mongoose downloads were
versions whose `mongodb` range resolves today to a vulnerable driver: every 8.x download (36%), Mongoose 9.0 to
9.11 (11%, 9.12.0 is the first on `~7.8`) and the 5.x-7.x lines (17%).

**Can Mongoose 8 run on driver 7 through `overrides`?** (`results/override-suite.json`, Mongoose's own test suite,
4,185 tests)

| setup | pass | fail | pending |
|---|---|---|---|
| stock (`mongodb` 6.20.0) | 4,137 | 0 | 48 |
| override `mongodb` 7.10.1 only | suite aborts after 1,105 tests: 709 pass, 397 fail | | |
| override `mongodb` 7.10.1 **and** `bson` 7.4.0 | 4,133 | 4 | 48 |
| same, replica set | 4,166 | 6 | 13 (stock: 4,172 / 0 / 13) |

Overriding only `mongodb` breaks things: Mongoose keeps bson 6 and driver 7 rejects its ObjectIds
(`Unsupported BSON version`). Override both, and what fails is:

- `isValidObjectId(6)` returns `false`
- `new ObjectId(<number>)` throws
- one serialized-size assertion (201 bytes on a single node, 202 on the replica set, against a 150-200 range)
- on a replica set, `watch(..., { hydrate: true })` gets `unknown field $changeStream.hydrate`

If your code does none of that, the override route is a lockfile change plus your own test run. The doctor greps
for those calls.

**Does the codemod keep behaviour?** (`results/codemod-behaviour.json`) A small Express-style data layer
(`fixtures/codemod-app`: hash-on-save hook, validation hook, query hook, pipeline updates) runs the same journey
four ways:

| | result |
|---|---|
| original code on Mongoose 8.24.15 | baseline |
| original code on Mongoose 9.13.6 | crashes at startup: `"skipOriginalStackTraces" is not a valid option to set` |
| codemod output on Mongoose 9.13.6 | identical to baseline |
| codemod output on Mongoose 8.24.15 | identical to baseline, so you can merge it before the bump |

Leaving out any one of the three runtime rules (`pre-next`, `update-pipeline`, `skip-original-stack-traces`)
makes the run on 9 diverge (`next is not a function`, `Cannot pass an array to query updates`, or the startup
crash). `filterquery-type` is a TypeScript rename and isn't covered by this run.

**Does it hold up on other people's code?** (`results/codemod-corpus.json`, `codemod-corpus-review.json`) I ran
the codemod read-only over 72 public Mongoose 8 app repos (pinned `repo@sha`, 2,984 source files, nothing
executed). It changed 59 files in 25 repos: 64 `pre` hooks with `next`, 7 pipeline updates and 3 `FilterQuery`
types. No rewritten file gained a parse error, and a second run changed nothing. A separate reviewer went through
all 81 rewritten hunks against the original sources and found 0 wrong and no missed hook. Left for a human: 2 hook
functions imported from another file and 3 uses of the removed `.caster`, plus 8 notes about subdocument
`deleteOne` hooks and 24 about Node targets below 20.19.

## Quickstart

```bash
git clone https://github.com/atokim4/mongo-srv-exit && cd mongo-srv-exit
npm ci

# 1. am I affected, and what's my cheapest way out?
npx tsx src/doctor/cli.ts /path/to/your/app          # --json for CI, exit 1 = affected

# 2. preview the Mongoose 9 rewrite (dry run prints a diff), then apply it
npx tsx src/codemod/cli.ts /path/to/your/app
npx tsx src/codemod/cli.ts /path/to/your/app --write

# 3. rerun the localhost SRV lab
npm run srv-repro
```

Requires Node 20.19+ (driver 7 and Mongoose 9 need it). The lab downloads a `mongod` binary on first run (mongodb-memory-server).

### Doctor output (fixture `npm-mongoose8-srv`)

```text
mongo-srv-doctor  GHSA-qmhq-mh7j-xr7c / CVE-2026-126837

A mongodb driver copy is inside the advisory range (>=3.3.3 <7.8.0).
The app uses mongodb+srv:// so the SRV redirect applies.
  - mongodb+srv:// at .env.example:1 (MONGODB_URI)

Driver copies (package-lock.json):
  VULNERABLE mongodb@6.20.0
      via mongoose@8.24.15 > mongodb@6.20.0
...
Route 1: Upgrade mongoose to 9.13.x (long-term fix)  [days]
  ...
Route 2: Stay on mongoose 8, override mongodb 7.10.1 + bson 7.4.0  [hours]
  ...
  ! src/ids.js:2 new ObjectId(<number>) throws on bson 7
  ...
Route 3: Same-day workaround: replace mongodb+srv:// with a mongodb:// host list  [minutes]
```

It reads npm (`package-lock.json` v2/v3), pnpm and yarn v1 lockfiles. It notices `.env*`, compose files and code
that use `mongodb+srv://` without printing any values, and checks your Node target (`engines`, `.nvmrc`,
`.tool-versions`, Dockerfile `FROM node:`) against driver 7 (>=20.19) and driver 8 (>=22.24). The override
snippets it prints were installed for real with npm, pnpm and yarn v1 (lockfiles in `fixtures/*-override`).

## The codemod

Built from the official [8 → 9 migration guide](https://mongoosejs.com/docs/migrating_to_9.html). It only
rewrites code when it can't change what the code does (on the paths the rules model: see the `pre-next`
row). If it isn't sure, it leaves the code alone
and prints `file:line`.

| rule | default | what it does |
|---|---|---|
| `pre-next` | on | `pre(hook, function (next) {...})` → no `next`. `next()` becomes `return`, `next(new Error())` becomes `throw`, `next(x)`, a caught error included, becomes `if (x) throw x` (Mongoose 8 only failed on a truthy argument). Applied only when every `next` call is the last thing on its path. |
| `update-pipeline` | on | `updateOne/updateMany/findOneAndUpdate/findByIdAndUpdate(filter, [stages])` gets `{ updatePipeline: true }`. Skipped if you already set it globally, and for native `collection.updateOne`. |
| `skip-original-stack-traces` | on | removes `mongoose.set('skipOriginalStackTraces', ...)`, which throws on 9 |
| `filterquery-type` | on | TypeScript `FilterQuery` → `QueryFilter` (named, aliased and `mongoose.FilterQuery`) |
| `return-document` | opt-in | `{ new: true }` → `{ returnDocument: 'after' }` (the guide says deprecated in 9.2, still works) |
| `index-background` | opt-in | drops `background` from `schema.index()` (on 9.13.6 it no longer errors, see the test, so this is cleanup) |
| `report` | on | flags without rewriting: isAsync hooks, `doc.updateOne(cb)`, `promiseOrCallback`, `use$geoWithin`, `useDb({ noListener })`, `.caster`, numeric ObjectIds, `new Model(obj, fields, true)`, UUID paths, custom-method hooks, subdocument `deleteOne` hooks, `doValidate(cb)`, `create<T>()`, bulkWrite pipelines, Node engine below 20.19 |

Hooks it leaves for you: `next` called inside a callback (`bcrypt.hash(pw, 10, (e, h) => next())`), code
after `next()`, `next` passed along, `throw` inside a `try` that would catch it, two-parameter hooks, and hook
functions that are imported or also called somewhere else. Those need
someone who knows what the hook is for.

Running it twice changes nothing the second time; every rule has a test for that.

## Tests

```bash
npm run typecheck && npm test
```

The suite covers the advisory range, all lockfile fixtures, the SRV lab on 6 driver versions, every codemod
rule with its idempotency check, and the 8-vs-9 behaviour run.

## Scope and honesty notes

- The repro is localhost only. It shows the driver behaviour with a stub DNS server and is not an exploit
  for real hosts.
- The override numbers come from Mongoose's own test suite, not from your app, so run your own tests too.
- Mongoose may still ship an 8.x on driver 7.8+. If it does, bump to that and skip all of this. As of
  2026-12-22 there is no such release or open plan that I could find.

MIT licensed. Built by Sunnatulla ([Upwork](https://www.upwork.com/freelancers/~01863728f2ee7efc87)).
