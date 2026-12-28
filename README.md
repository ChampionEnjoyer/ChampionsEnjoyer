# ChampionsEnjoyer — Pokémon Champions Team Lab

Build, analyze, and evolve teams right in the browser: **[https://championenjoyer.github.io/ChampionsEnjoyer/](https://championenjoyer.github.io/ChampionsEnjoyer/)**

The browser app saves evolution checkpoints automatically (~12 seconds) so you can resume if a tab pauses. On phones and iPads, though, locking the screen or switching apps suspends browser tabs.

## What the lab can do

- **Build or fill a team.** New teams start empty. Pick Pokémon one at a time, or tap **Fill** and the lab adds Pokémon that cover your team's weak types and its missing roles (speed control, Fake Out, Intimidate), with an item and four moves on each.
- **Evolve.** Tries small legal changes and keeps one only if it beats your current team on fresh games. With *Any legal Pokémon* on, it can also swap in Pokémon that are not on the top teams; every swap must pass a second test on 1,200 new games (z of at least 1.645) before it is kept.
- **Mega check** (Roster tab). Tests whether the Mega Stone beats the best other item for a Pokémon.
- **Counter test** (Roster tab). Lets the most used teams adapt to yours, then measures how much your win rate falls against them on new games. A stress test, not a forecast.
- **Sweep** (GitHub only, takes hours). Tries every legal Pokémon in every slot you are willing to change, every legal item, and every ability each Pokémon can have. See *Sweep* below.
- **Set library** (GitHub only, runs weekly). Finds the best tested moves, item, ability and spread for every legal Pokémon by playing games, and saves them in `data/set-library.json`. See *Building the set library* below.
- **Ratings and pairings** (GitHub only, runs weekly). Plays thousands of different teams to rate every legal Pokémon, and pairs of Pokémon, separately against strong meta teams and against a broad off-meta mix; saved in `data/ratings.json`. See *Building the ratings* below. The team builder does not use it yet.
- **Opponent play.** Both sides are played by the same game AI: a one-turn lookahead with open team sheets. It uses Tailwind, Trick Room, Fake Out, redirection and Helping Hand the way players do. It does not bluff or scout, so treat win rates as a comparison between teams, not as a prediction of ladder results. The AI's tuning numbers can be improved by self-play on GitHub (*Learning the opponent AI* below); the home page shows which numbers are in use.

## Run long evolutions & tournaments with your screen off (free, on your own GitHub)

If you want a search to finish while your device is locked or closed, run it in your own free GitHub account using GitHub Actions—no server or credit card needed.

### One-time setup
1. **[Fork this repository](https://github.com/ChampionEnjoyer/ChampionsEnjoyer/fork)** to your own GitHub account (keep the fork **Public** so GitHub Actions stays free).
2. In **your fork**, open the **Actions** tab.
3. Because GitHub disables workflows on new forks by default, click **"I understand my workflows, go ahead and enable them."**

### Running a team
1. In your fork, open **`evolve-input.txt`** → click the **pencil (Edit)** icon → replace its contents with your team exported from Champions Lab (or Pokémon Showdown) → click **Commit changes**.
2. Go to **Actions** → select **Evolve, tournament or sweep (background run)** on the left → click **Run workflow**.
3. Keep the default branch (`main`) and choose your settings:
   - **mode:** `evolve` (targeted tweaks), `tournament` (broader elimination search), `sweep` (every legal Pokémon, item and ability, in stages) or `full` (a sweep, then an evolve pass on its result for moves, Stat Points and natures, then one final check against your original team)
   - **budget:** must match `mode`
     - For `evolve`, `sweep` and `full`: `quick`, `standard`, or `thorough`
     - For `tournament`: `sprint`, `focused`, or `rigorous`
   - **star:** optional Pokémon species name that must stay on the team and is picked in at least the share of games below (blank for none)
   - **keep:** optional list of more Pokémon that must stay, separated by commas, for example `Greninja, Incineroar`. By default their items, abilities and moves can still change; only the Pokémon itself is protected from swaps. Add `:item`, `:ability`, `:moves`, `:spread` (Stat Points and nature) or `:set` (all of these) after a name to freeze that part too, for example `Greninja:item, Incineroar`. A name that is not on the team, or a freeze word that is not one of these, stops the run with a clear message
   - **share:** minimum % of games the star is picked in (`10` to `100`, default `35`)
   - **allow_swap:** allow replacing a Pokémon with a different species
   - **field:** leave blank for all meta teams (or enter a small number like `3` for a quick test)
   - **sweep_width:** sweep and full only. `all` tries every legal Pokémon; a number such as `60` tries only the 60 best fits per slot (faster)
   - **time_limit_min:** the run stops itself here and saves what it has. `110` is right for evolve and tournament; use `240` for a `standard` full run and `345` for a thorough sweep or a thorough full run
4. Click the green **Run workflow** button. You can safely close your browser or lock your device.

### Getting your results
When the run turns green, open it and scroll to the **Summary** section to view the win rates, accepted changes, and the **Evolved team** export block. Copy that block and import it back into the website using **Paste a team**.

At the bottom of the run page, you can also download the **`evolve-result-<run_id>`** artifact (kept for 30 days) containing `summary.md`, `original-team.txt`, `evolved-team.txt`, and `result.json`.

### Sweep
`sweep` is the exhaustive search. For each slot you did not mark as the star it tries **every** legal Pokémon (with the set the Fill button would build for it), every legal item for each Pokémon on the team (Item Clause respected, Mega Stones only for the Pokémon they belong to), and every ability each Pokémon can have. Moves and spreads are not swept; run a normal `evolve` afterwards for those, or use mode `full`, which does both in one run.

Thousands of options cannot each be played for long, so it works in stages: every option gets a short look, the better-looking ones get more games, and the best three get a fresh test against the whole field on games nothing was picked on. A change is kept only at z of at least 2.33 (a stricter bar than evolve, because so many options were tried); a promising near miss gets one longer test. Then it starts another round on the changed team, up to the depth's limit, and finishes with a validation against your original team on new games.

What to expect: the early looks are short, so the sweep reliably finds large gains and can miss small ones. "Nothing cleared the bar" does not prove there is no better option; the summary lists the best-looking options and how the finalists tested.

Time (on GitHub's 2-core runner, about 14 games a second; more cores are faster): `quick` about 40 minutes, `standard` about 1 to 2 hours, `thorough` about 4 to 5 hours.

#### Mode `full` (sweep, then polish)
`full` runs the sweep first, then an evolve pass on the sweep's result (moves, Stat Points, natures and a few more swaps), then compares the final team with your original on fresh games that nothing was chosen on. The sweep may use all of the time limit except a reserve (a quarter of the limit, at least 30 minutes, at most 40%) kept for the polish and the final check, so give it more time than a sweep alone. If the time limit hits during the sweep, the polish is skipped and the summary says so. The summary lists each change with its step, and shows how much each step added.

How to read the win rates: they come from games the built-in opponent AI plays on both sides, with your star picked in every game, so they run lower than the plan-based numbers on the website. Compare the original and evolved rows with each other.

### Learning the opponent AI
The opponent AI has 24 tuning numbers (how much a KO is worth, how much Tailwind is worth, how the four Pokémon are picked at team preview, and so on). The workflow **Learn the opponent AI (self-play)** runs once a week (Sundays) and can also be started by hand. It makes variants of the current numbers, plays each against the current best on thousands of games, and keeps a variant only if it wins on fresh games (z of at least 2, roughly 52% or better over a couple of thousand games), also wins on teams held out of the search, and still plays Fake Out, Tailwind, Trick Room, Follow Me and Helping Hand about as often as before. A final check on new games must show it beating both the starting numbers and the original hand-set numbers.

It never touches your main branch. When it finds better numbers it pushes `data/bot-params.json` to a branch called `learning` and puts a review link in the run summary. **Merging that branch is what makes the website and later runs use the new numbers.** If you do not merge, next week's run builds on the unmerged branch.

Limits, plainly: the learned AI is better at beating the old AI. It plays against itself, not people, so that does not make it more human. Gains per week are small. After a merge, win rates in Evolve and the Counter test can shift, because the opponents play differently; compare runs made with the same version (shown on the home page). To go back, revert the merge or delete the numbers inside `params` in `data/bot-params.json`.

If your fork is private, a weekly job of about 5 hours uses most of GitHub's free minutes; keep the fork public. GitHub also pauses scheduled workflows in a repository with no activity for 60 days.

### Building the set library
The workflow **Build the set library (best set for every Pokémon)** finds the best moves, item, ability and Stat Point spread for each legal Pokémon by playing games. For every Pokémon it builds a test team around it (the teammates Fill would pick on one pass, a top team's Pokémon on the next), freezes the five teammates, and brings the Pokémon to every game. Then it tries every legal item and ability, every legal move in every move slot, and a grid of spreads, in stages: every option gets a short look, the better ones get more games, and the best three get a fresh test against the whole field. A change is kept only if it wins that fresh test (z of at least 2.33 and at least 2 points) and then still wins on a separate validation of several hundred new games (z of at least 1). Each week starts from last week's best set, and the Pokémon tested least often go first, so the library keeps improving.

It runs once a week (Wednesdays) and can be started by hand under **Actions**. The Pokémon are split into slices that run side by side (10 by default; GitHub's free plan allows 20 jobs at once, so 10 leaves room for other work), and a final job puts the slices together. A slice that fails or runs out of time leaves its Pokémon as they were. When it finishes, it saves `data/set-library.json` on a branch called `knowledge` and puts a review link in the run summary. **It never touches your main branch; merging the `knowledge` branch is what makes it count.**

Settings when you start it by hand: **depth** (`quick` is up to two rounds per Pokémon, the second only if the first found a change; `standard` is full-size looks, up to three rounds, and about twice the games; `smoke` is a short pipeline check on two Pokémon that saves to a separate `knowledge-smoke` branch), **slices**, **time_limit_min** (how long each job tests before it saves and stops; up to 215), **field** (opponent teams per test), **only** (test just the Pokémon you list), **publish**, and **free_protect**. Run `smoke` once first to check the pipeline works in your fork.

How long it takes: on a public repository GitHub's standard runners have 4 processor cores, and each job plays roughly 15 to 30 games a second. A quick pass of all legal Pokémon is roughly 1.2 to 1.5 million games, spread over the jobs, so expect a couple of hours per job. The first run prints its real speed in the summary; if it is slower than that, the job stops before it starts a Pokémon it cannot finish and picks up where it left off next week.

Protect and Detect stay in every set unless you turn on **free_protect**. Players nearly always carry one, and the simulated AI's use of Protect is the least human part of its play, so a search that dropped it could be exploiting the AI instead of finding a better set.

Limits, plainly:
- "Best" means best against the simulated opponents in the test teams, not proven against real players. A set that "held" was not beaten by anything this run tried; that does not prove it is the best possible.
- Each Pokémon is tested in one team at a time, so a set that is great in the test team can be weaker in yours. Two passes in different teams make that less likely, not impossible.
- Short early looks are noisy, so the search reliably finds large gains and can miss small ones.
- Keep the repository public. In a private repository the weekly job would use far more than the free minutes. GitHub also pauses scheduled workflows in a repository with no activity for 60 days, and its Terms limit GitHub-hosted runners to work for the project and say that excessive use may be restricted. This job is tied to publishing the app's own data, but the weekly size is yours to choose: lower **slices** or **time_limit_min** to use less.
- Commits made by the workflow itself do not rebuild your GitHub Pages site; merging the branch yourself does.

### Building the ratings
The workflow **Build the ratings (how well each Pokémon and pair does)** rates every legal Pokémon as a team member. It builds thousands of different teams of six, each around a Pokémon it wants to learn about (some are random teams leaning toward Pokémon the meta uses, some are completed by Fill, some are top teams with one or two members replaced), and plays each team against two fixed groups of opponents: strong teams from `data/meta.json` ("top"), and a broad mix of unusual teams built around Pokémon the meta barely uses ("off-meta"). Every Pokémon plays with the best set the set library has found, or Fill's default set if it has none, so run the set library first when you can.

From the win counts it fits, for each group of opponents, a rating per Pokémon (win-rate points above an average Pokémon, with the teammates roughly equal) and a synergy per pair. Small samples are pulled toward zero, so a few lucky games cannot make a rating, and last week's file is the starting point, so the ratings keep improving without storing every game. The run summary shows the highest and lowest rated Pokémon and a **reliability** figure: how well two halves of the games agree. Above about 70% the ranking is mostly signal; below that it is still partly luck and needs more weekly runs.

It runs once a week (Thursdays) and can be started by hand under **Actions** (settings: **smoke**, **slices**, **time_limit_min**). When it finishes it saves `data/ratings.json` on a branch called `ratings` and puts a review link in the run summary. **It never touches your main branch; merging the `ratings` branch is what makes it count.** `smoke` is a short pipeline check that saves to `ratings-smoke`.

Limits, plainly:
- A rating is measured in the teams this job builds, against the simulated opponents. It is a guide for choosing teammates and swaps, not proof against real players.
- Pair synergies need far more games than single ratings. Treat them as tentative; the summary says how many would look strong by luck alone.
- The team builder does not read `data/ratings.json` yet; merging it changes nothing in the app until that step is built.

### Notes
- **Long runs:** `evolve` and `tournament` stop themselves at the time limit (110 minutes by default) and write the best unvalidated candidate found so far if they have not finished. The job allows up to 360 minutes; raise **time_limit_min** (up to 345) for a `rigorous` tournament or a sweep.
- **No auto-commits to your main branch:** Evolve, tournament and sweep write nothing back; results live in each run's Summary and artifact. Only the learning, set-library and ratings workflows commit, and only to the `learning`, `knowledge` and `ratings` branches.
- **Updates:** If this main repo adds meta or engine updates, click **Sync fork** at the top of your fork to pull them in (you may need to re-paste your team into `evolve-input.txt` afterward).
